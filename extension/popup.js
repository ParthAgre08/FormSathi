const BACKEND_BASE_URL = "http://127.0.0.1:5000";

const scanBtn = document.getElementById("scan-btn");
const languageSelect = document.getElementById("language-select");
const summaryBar = document.getElementById("summary-bar");
const fieldCountEl = document.getElementById("field-count");
const ttsStatusBox = document.getElementById("tts-status");
const messageBox = document.getElementById("message-box");
const fieldsList = document.getElementById("fields-list");

let currentAudio = null;
let currentAudioUrl = null;
let activeSpeakButton = null;
let currentRequestId = 0;

scanBtn.addEventListener("click", handleScanClick);
languageSelect.addEventListener("change", () => {
  stopCurrentAudio();
  clearTtsStatus();
});

/**
 * Trigger form field detection on the active browser tab.
 */
async function handleScanClick() {
  stopCurrentAudio();
  clearTtsStatus();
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
 * Show a non-destructive TTS status or error banner above the field cards.
 */
function showTtsStatus(text, variant) {
  ttsStatusBox.textContent = text;
  ttsStatusBox.className = "message-box tts-status";
  if (variant) {
    ttsStatusBox.classList.add(variant);
  }
}

function clearTtsStatus() {
  ttsStatusBox.textContent = "";
  ttsStatusBox.className = "message-box tts-status hidden";
}

/**
 * Stop any currently playing question audio and reset button states.
 */
function stopCurrentAudio() {
  currentRequestId += 1;

  if (currentAudio) {
    currentAudio.pause();
    currentAudio.currentTime = 0;
    currentAudio = null;
  }

  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }

  if (activeSpeakButton) {
    activeSpeakButton.disabled = false;
    activeSpeakButton.classList.remove("playing");
    activeSpeakButton.textContent = "\uD83D\uDD0A Ask";
    activeSpeakButton = null;
  }
}

/**
 * Request spoken audio for a non-sensitive field from the Flask backend.
 */
async function handleSpeakClick(field, buttonEl) {
  // Never allow TTS requests for sensitive fields
  if (field.sensitive) {
    return;
  }

  stopCurrentAudio();
  clearTtsStatus();

  if (!field.fieldId) {
    showTtsStatus(
      `Unsupported field: no predefined question is available for "${field.label}".`,
      "empty"
    );
    return;
  }

  const languageCode = languageSelect.value;
  const requestId = currentRequestId;
  activeSpeakButton = buttonEl;
  buttonEl.disabled = true;
  buttonEl.textContent = "Loading...";

  try {
    const response = await fetch(`${BACKEND_BASE_URL}/speak`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        field_id: field.fieldId,
        language_code: languageCode
      })
    });

    if (requestId !== currentRequestId) {
      return;
    }

    if (!response.ok) {
      let errorMessage = `Voice request failed (HTTP ${response.status}).`;
      try {
        const errData = await response.json();
        if (errData && errData.error) {
          errorMessage = errData.error;
        }
      } catch (_) {
        // Keep default HTTP error message
      }
      showTtsStatus(errorMessage, "error");
      stopCurrentAudio();
      return;
    }

    const audioBlob = await response.blob();
    if (requestId !== currentRequestId) {
      return;
    }
    const audioUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(audioUrl);

    currentAudio = audio;
    currentAudioUrl = audioUrl;

    buttonEl.disabled = false;
    buttonEl.classList.add("playing");
    buttonEl.textContent = "Playing...";

    audio.addEventListener("ended", () => {
      if (currentAudio === audio) {
        stopCurrentAudio();
      }
    });

    audio.addEventListener("error", () => {
      if (currentAudio === audio) {
        stopCurrentAudio();
        showTtsStatus("Failed to play the generated audio.", "error");
      }
    });

    try {
      await audio.play();
    } catch (playError) {
      if (currentAudio === audio) {
        stopCurrentAudio();
        showTtsStatus("Audio playback failed in the popup.", "error");
      }
    }
  } catch (error) {
    if (requestId !== currentRequestId) {
      return;
    }
    stopCurrentAudio();
    showTtsStatus(
      "Could not connect to the FormSaathi backend at http://127.0.0.1:5000. Make sure Flask is running.",
      "error"
    );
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

    const bottomRow = document.createElement("div");
    bottomRow.className = "field-bottom";

    const statusBadge = document.createElement("span");
    statusBadge.className = field.sensitive
      ? "field-status status-manual"
      : "field-status status-voice";
    statusBadge.textContent = field.sensitive
      ? "\uD83D\uDD12 Manual entry"
      : "Voice eligible";

    bottomRow.appendChild(statusBadge);

    // Only non-sensitive fields get a speaker button
    if (!field.sensitive) {
      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "speak-btn";
      speakBtn.textContent = "\uD83D\uDD0A Ask";
      speakBtn.title = `Listen to question for ${field.label}`;
      speakBtn.addEventListener("click", () => handleSpeakClick(field, speakBtn));
      bottomRow.appendChild(speakBtn);
    }

    item.appendChild(topRow);
    item.appendChild(bottomRow);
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

  /**
   * Map field metadata (never field values) to a supported backend field_id.
   */
  function resolveSupportedFieldId(el, label) {
    const normalizedText = [
      label,
      el.getAttribute("name") || "",
      el.getAttribute("id") || ""
    ]
      .join(" ")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase();

    if (/\bfull[\s_-]*name\b/.test(normalizedText)) {
      return "full_name";
    }
    if (/\bdistrict\b/.test(normalizedText)) {
      return "district";
    }
    if (/\bage\b/.test(normalizedText)) {
      return "age";
    }
    if (/\bannual[\s_-]*income\b/.test(normalizedText)) {
      return "annual_income";
    }
    if (/\beducation[\s_-]*level\b/.test(normalizedText)) {
      return "education_level";
    }

    return null;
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
    const fieldId = sensitive ? null : resolveSupportedFieldId(el, label);

    detected.push({
      label,
      type,
      sensitive,
      fieldId
    });
  });

  return detected;
}
