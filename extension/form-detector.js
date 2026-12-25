(() => {
  if (window.FormSaathiDetector) {
    return;
  }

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

  function cleanText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function cleanLabelText(text) {
    return cleanText(text).replace(/\s*\*$/, "").trim();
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

  function isSearchLikeField(el, label, fieldType) {
    if (fieldType === "search") {
      return true;
    }
    if (el.closest('[role="search"]')) {
      return true;
    }
    const nameOrId = `${el.getAttribute("name") || ""} ${el.getAttribute("id") || ""}`.trim();
    const form = el.closest("form");
    const isSingleInputForm =
      form && form.querySelectorAll("input:not([type='hidden']):not([type='submit']):not([type='button']), select, textarea").length === 1;

    if (isSingleInputForm && /\b(search|query|q|s|keyword)\b/i.test(`${label} ${nameOrId}`)) {
      return true;
    }

    return false;
  }

  /**
   * Collect visible, enabled form field metadata without reading entered values.
   */
  function collectFieldsInternal() {
    const elements = document.querySelectorAll("input, select, textarea");
    const detected = [];

    elements.forEach((el) => {
      if (el.closest("#formsaathi-widget-host")) {
        return;
      }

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
      const searchLike = isSearchLikeField(el, label, type);

      detected.push({
        label,
        type,
        sensitive,
        fieldId,
        searchLike,
        formEl: el.closest("form"),
        element: el
      });
    });

    return detected;
  }

  /**
   * Return serializable field metadata for the popup's executeScript call.
   */
  function detectFormFields() {
    return collectFieldsInternal().map(({ label, type, sensitive, fieldId }) => ({
      label,
      type,
      sensitive,
      fieldId
    }));
  }

  function extractFormHeading(primaryForm) {
    const selectors = "h1, h2, h3, legend";

    if (primaryForm) {
      const innerHeading = primaryForm.querySelector(selectors);
      if (innerHeading && cleanText(innerHeading.textContent)) {
        return cleanText(innerHeading.textContent);
      }

      const container =
        primaryForm.closest("main, section, article, .container, .card") ||
        primaryForm.parentElement;

      if (container && container !== document.body) {
        const containerHeading = container.querySelector("header h1, header h2, h1, h2, h3");
        if (containerHeading && cleanText(containerHeading.textContent)) {
          return cleanText(containerHeading.textContent);
        }
      }
    }

    const pageHeading = document.querySelector("main h1, h1");
    if (pageHeading && cleanText(pageHeading.textContent)) {
      return cleanText(pageHeading.textContent);
    }

    return "";
  }

  function extractFormMetadata(primaryForm, fields) {
    const heading = extractFormHeading(primaryForm);
    const formAriaOrTitle = primaryForm
      ? cleanText(primaryForm.getAttribute("aria-label") || primaryForm.getAttribute("title") || "")
      : "";
    const docTitle = cleanText(document.title);

    const title =
      (heading && heading.length <= 120 ? heading : "") ||
      formAriaOrTitle ||
      docTitle ||
      "Web Form";

    const formAttrs = primaryForm
      ? `${primaryForm.getAttribute("id") || ""} ${primaryForm.getAttribute("name") || ""}`
      : "";
    const labelsSample = fields.map((f) => f.label).join(" ");
    const metadataSource = `${heading} ${docTitle} ${formAriaOrTitle} ${formAttrs}`.toLowerCase();

    // Only identify scholarship form when clearly supported by form metadata; never invent a purpose
    const isScholarship = /\bscholarship\b/i.test(metadataSource);

    return {
      title,
      heading: heading || title,
      labelsSummary: labelsSample,
      formType: isScholarship ? "scholarship" : "generic"
    };
  }

  /**
   * Detect whether the page contains a meaningful form and return fields + metadata.
   */
  function scanPageForms() {
    const allFields = collectFieldsInternal();
    const meaningfulFields = allFields.filter((f) => !f.searchLike);

    if (meaningfulFields.length < 2) {
      return {
        hasMeaningfulForm: false,
        formMetadata: null,
        fields: []
      };
    }

    // Find the primary <form> with the most meaningful fields, if one exists
    const formCounts = new Map();
    meaningfulFields.forEach((field) => {
      if (field.formEl) {
        formCounts.set(field.formEl, (formCounts.get(field.formEl) || 0) + 1);
      }
    });

    let primaryForm = null;
    let maxCount = 0;
    formCounts.forEach((count, formEl) => {
      if (count > maxCount) {
        maxCount = count;
        primaryForm = formEl;
      }
    });

    // Require either a <form> with >= 2 fields or >= 2 meaningful fields on the page
    const scopedFields =
      primaryForm && maxCount >= 2
        ? meaningfulFields.filter((f) => f.formEl === primaryForm)
        : meaningfulFields;

    if (scopedFields.length < 2) {
      return {
        hasMeaningfulForm: false,
        formMetadata: null,
        fields: []
      };
    }

    const formMetadata = extractFormMetadata(primaryForm, scopedFields);

    return {
      hasMeaningfulForm: true,
      formMetadata,
      fields: scopedFields.map(({ label, type, sensitive, fieldId, element }) => ({
        label,
        type,
        sensitive,
        fieldId,
        element
      }))
    };
  }

  window.FormSaathiDetector = {
    detectFormFields,
    scanPageForms
  };
})();
