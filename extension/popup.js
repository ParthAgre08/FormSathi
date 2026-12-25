const scanBtn = document.getElementById("scan-btn");
const summaryBar = document.getElementById("summary-bar");
const fieldCountEl = document.getElementById("field-count");
const messageBox = document.getElementById("message-box");
const fieldsList = document.getElementById("fields-list");

scanBtn.addEventListener("click", handleScanClick);

/**
 * Trigger form field detection on the active browser tab.
 */
async function handleScanClick() {
  resetResults();
  scanBtn.disabled = true;
  scanBtn.textContent = "Scanning...";

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id || isUnsupportedUrl(tab.url)) {
      showMessage(
        "This page cannot be scanned. Open a regular webpage or local demo form and try again.",
        "error"
      );
      return;
    }

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: detectFormFields
    });

    if (!injectionResults || injectionResults.length === 0) {
      showMessage("Unable to scan this page. Please refresh and try again.", "error");
      return;
    }

    const fields = injectionResults[0].result || [];

    if (fields.length === 0) {
      summaryBar.classList.remove("hidden");
      fieldCountEl.textContent = "0";
      showMessage("No visible form fields were found on this page.", "empty");
      return;
    }

    renderFields(fields);
  } catch (error) {
    showMessage(
      "Scan failed. Make sure this page allows extensions and try refreshing the tab.",
      "error"
    );
  } finally {
    scanBtn.disabled = false;
    scanBtn.textContent = "Scan Form";
  }
}

/**
 * Check for browser-internal or restricted URLs that scripting cannot access.
 */
function isUnsupportedUrl(url) {
  if (!url) {
    return true;
  }

  const restrictedPrefixes = [
    "chrome://",
    "chrome-extension://",
    "edge://",
    "about:",
    "view-source:",
    "https://chrome.google.com/webstore",
    "https://chromewebstore.google.com"
  ];

  return restrictedPrefixes.some((prefix) => url.startsWith(prefix));
}

/**
 * Clear previous scan output from the popup UI.
 */
function resetResults() {
  fieldsList.innerHTML = "";
  summaryBar.classList.add("hidden");
  messageBox.classList.add("hidden");
  messageBox.classList.remove("error", "empty");
}

/**
 * Show a status, empty, or error message in the popup.
 */
function showMessage(text, variant) {
  messageBox.textContent = text;
  messageBox.className = "message-box";
  if (variant) {
    messageBox.classList.add(variant);
  }
}

/**
 * Render detected fields as rounded cards inside the popup.
 */
function renderFields(fields) {
  summaryBar.classList.remove("hidden");
  fieldCountEl.textContent = String(fields.length);
  messageBox.classList.add("hidden");

  fields.forEach((field) => {
    const item = document.createElement("li");
    item.className = "field-card";

    const topRow = document.createElement("div");
    topRow.className = "field-top";

    const labelEl = document.createElement("span");
    labelEl.className = "field-label";
    labelEl.textContent = field.label;

    const typeBadge = document.createElement("span");
    typeBadge.className = "type-badge";
    typeBadge.textContent = field.type;

    topRow.appendChild(labelEl);
    topRow.appendChild(typeBadge);

    const statusBadge = document.createElement("span");
    statusBadge.className = field.sensitive
      ? "field-status status-manual"
      : "field-status status-voice";
    statusBadge.textContent = field.sensitive
      ? "\uD83D\uDD12 Manual entry"
      : "Voice eligible";

    item.appendChild(topRow);
    item.appendChild(statusBadge);
    fieldsList.appendChild(item);
  });
}

/**
 * Runs inside the active webpage to collect form field metadata only.
 * Does NOT read or return any entered field values.
 */
function detectFormFields() {
  const IGNORED_INPUT_TYPES = new Set([
    "hidden",
    "submit",
    "button",
    "reset",
    "image"
  ]);

  // Match whole words for sensitive identity, financial, or credential fields
  const SENSITIVE_PATTERN =
    /\b(aadhaar|aadhar|uidai|pan|otp|password|passcode|pin|cvv|bank|ifsc|iban|ssn|passport|account\s*(no|number)?|card\s*(no|number)?|credit\s*card|debit\s*card)\b/i;

  function isElementVisibleAndEnabled(el) {
    if (el.disabled) {
      return false;
    }

    const parentFieldset = el.closest("fieldset");
    if (parentFieldset && parentFieldset.disabled) {
      return false;
    }

    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }

    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function cleanLabelText(text) {
    return text.replace(/\s+/g, " ").replace(/\s*\*$/, "").trim();
  }

  function extractFieldLabel(el) {
    // 1. Associated <label> element(s)
    if (el.labels && el.labels.length > 0) {
      const labelText = cleanLabelText(el.labels[0].textContent || "");
      if (labelText) {
        return labelText;
      }
    }

    // 2. Wrapping <label> fallback
    const parentLabel = el.closest("label");
    if (parentLabel) {
      const labelText = cleanLabelText(parentLabel.textContent || "");
      if (labelText) {
        return labelText;
      }
    }

    // 3. ARIA label attributes
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel && ariaLabel.trim()) {
      return cleanLabelText(ariaLabel);
    }

    const labelledById = el.getAttribute("aria-labelledby");
    if (labelledById) {
      const refEl = document.getElementById(labelledById);
      if (refEl && refEl.textContent) {
        return cleanLabelText(refEl.textContent);
      }
    }

    // 4. Placeholder, name, or id attributes
    const placeholder = el.getAttribute("placeholder");
    if (placeholder && placeholder.trim()) {
      return cleanLabelText(placeholder);
    }

    const fallbackAttr = el.getAttribute("name") || el.getAttribute("id");
    if (fallbackAttr && fallbackAttr.trim()) {
      return fallbackAttr.replace(/[_-]+/g, " ").trim();
    }

    return "Unnamed Field";
  }

  function getFieldType(el) {
    const tag = el.tagName.toLowerCase();

    if (tag === "select") {
      return "dropdown";
    }

    if (tag === "textarea") {
      return "textarea";
    }

    const rawType = (el.getAttribute("type") || "text").toLowerCase();
    if (rawType === "number") {
      return "number";
    }

    if (rawType === "text" || !rawType) {
      return "text";
    }

    return rawType;
  }

  function isSensitiveField(el, label, fieldType) {
    if (fieldType === "password") {
      return true;
    }

    const metadataText = [
      label,
      el.getAttribute("name") || "",
      el.getAttribute("id") || "",
      el.getAttribute("placeholder") || "",
      el.getAttribute("autocomplete") || ""
    ]
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2");

    return SENSITIVE_PATTERN.test(metadataText);
  }

  const elements = document.querySelectorAll("input, select, textarea");
  const detected = [];

  elements.forEach((el) => {
    const tag = el.tagName.toLowerCase();
    const rawType = (el.getAttribute("type") || "text").toLowerCase();

    if (tag === "input" && IGNORED_INPUT_TYPES.has(rawType)) {
      return;
    }

    if (!isElementVisibleAndEnabled(el)) {
      return;
    }

    const label = extractFieldLabel(el);
    const type = getFieldType(el);
    const sensitive = isSensitiveField(el, label, type);

    detected.push({
      label,
      type,
      sensitive
    });
  });

  return detected;
}
