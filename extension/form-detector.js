(() => {
  if (window.FormSaathiDetector) {
    return;
  }

  const IGNORED_INPUT_TYPES = new Set([
    "hidden",
    "submit",
    "button",
    "reset",
    "image",
    "file",
    "range",
    "color"
  ]);

  // Match whole words for sensitive identity, financial, or credential fields
  const SENSITIVE_PATTERN =
    /\b(aadhaar|aadhar|uidai|pan|otp|password|passcode|pin|cvv|cvc|bank|ifsc|iban|ssn|passport|account\s*(no|number)?|card\s*(no|number)?|credit\s*card|debit\s*card)\b/i;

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

  function extractRadioGroupLabel(el) {
    const fieldset = el.closest("fieldset");
    if (fieldset) {
      const legend = fieldset.querySelector("legend");
      if (legend && cleanLabelText(legend.textContent)) {
        return cleanLabelText(legend.textContent);
      }
    }

    const container = el.closest("[role='radiogroup'], .form-group, .field, .question");
    if (container) {
      const aria = container.getAttribute("aria-label");
      if (aria && cleanLabelText(aria)) {
        return cleanLabelText(aria);
      }
      const heading = container.querySelector("label:not(:has(input)), .label, legend, p, span");
      if (heading && !heading.contains(el) && cleanLabelText(heading.textContent)) {
        return cleanLabelText(heading.textContent);
      }
    }

    const fallbackAttr = el.getAttribute("name") || el.getAttribute("id");
    if (fallbackAttr && fallbackAttr.trim()) {
      return fallbackAttr.replace(/[_-]+/g, " ").trim();
    }
    return "Choice";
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

  function extractSelectOptions(el) {
    if (!el || el.tagName.toLowerCase() !== "select") {
      return [];
    }
    const opts = [];
    Array.from(el.options || []).forEach((opt) => {
      if (opt.disabled) {
        return;
      }
      const val = String(opt.value || "").trim();
      const txt = cleanText(opt.textContent || "");
      // Skip placeholder options like "-- Select your district --" with empty value
      if (!val && /^[-–—\s]*select\b/i.test(txt)) {
        return;
      }
      if (!val && !txt) {
        return;
      }
      opts.push({ value: val, text: txt || val });
    });
    return opts;
  }

  function extractRadioOptionLabel(radioEl) {
    if (radioEl.labels && radioEl.labels.length > 0) {
      const txt = cleanLabelText(radioEl.labels[0].textContent || "");
      if (txt) {
        return txt;
      }
    }
    const parentLabel = radioEl.closest("label");
    if (parentLabel) {
      const txt = cleanLabelText(parentLabel.textContent || "");
      if (txt) {
        return txt;
      }
    }
    return cleanText(radioEl.value || radioEl.id || "Option");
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
      form &&
      form.querySelectorAll(
        "input:not([type='hidden']):not([type='submit']):not([type='button']), select, textarea"
      ).length === 1;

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
    const seenRadioGroups = new Map();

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

      const formEl = el.closest("form");
      const type = getFieldType(el);

      // Group radio inputs sharing the same name into a single logical field
      if (tag === "input" && rawType === "radio") {
        const groupName = el.getAttribute("name") || el.id || `radio_${detected.length}`;
        const existingGroup = seenRadioGroups.get(groupName);
        const optionObj = {
          value: String(el.value || "").trim(),
          text: extractRadioOptionLabel(el)
        };
        if (existingGroup) {
          existingGroup.options.push(optionObj);
          existingGroup.elements.push(el);
          return;
        }

        const groupLabel = extractRadioGroupLabel(el);
        const sensitive = isSensitiveField(el, groupLabel, type);
        const fieldId = sensitive ? null : resolveSupportedFieldId(el, groupLabel);
        const fieldObj = {
          label: groupLabel,
          type: "radio",
          sensitive,
          fieldId,
          required: Boolean(el.required),
          min: null,
          max: null,
          step: null,
          options: sensitive ? [] : [optionObj],
          searchLike: false,
          formEl,
          element: el,
          elements: [el]
        };
        seenRadioGroups.set(groupName, fieldObj);
        detected.push(fieldObj);
        return;
      }

      const label = extractFieldLabel(el);
      const sensitive = isSensitiveField(el, label, type);
      const fieldId = sensitive ? null : resolveSupportedFieldId(el, label);
      const searchLike = isSearchLikeField(el, label, type);
      const options = sensitive ? [] : extractSelectOptions(el);

      detected.push({
        label,
        type,
        sensitive,
        fieldId,
        required: Boolean(el.required),
        min: el.getAttribute("min"),
        max: el.getAttribute("max"),
        step: el.getAttribute("step"),
        options,
        searchLike,
        formEl,
        element: el,
        elements: [el]
      });
    });

    return detected;
  }

  /**
   * Return serializable field metadata for the popup's executeScript call.
   */
  function detectFormFields() {
    return collectFieldsInternal().map(
      ({ label, type, sensitive, fieldId, required, options }) => ({
        label,
        type,
        sensitive,
        fieldId,
        required,
        options
      })
    );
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
      fields: scopedFields.map(
        ({ label, type, sensitive, fieldId, required, min, max, step, options, element, elements }) => ({
          label,
          type,
          sensitive,
          fieldId,
          required,
          min,
          max,
          step,
          options,
          element,
          elements
        })
      )
    };
  }

  window.FormSaathiDetector = {
    detectFormFields,
    scanPageForms
  };
})();
