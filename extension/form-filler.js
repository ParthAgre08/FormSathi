(() => {
  if (window.FormSaathiFiller) {
    return;
  }

  function setNativeValue(el, value) {
    const tag = el.tagName.toLowerCase();
    let proto = window.HTMLInputElement.prototype;
    if (tag === "textarea") {
      proto = window.HTMLTextAreaElement.prototype;
    } else if (tag === "select") {
      proto = window.HTMLSelectElement.prototype;
    }

    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor && typeof descriptor.set === "function") {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  function setNativeChecked(el, checked) {
    const descriptor = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "checked"
    );
    if (descriptor && typeof descriptor.set === "function") {
      descriptor.set.call(el, Boolean(checked));
    } else {
      el.checked = Boolean(checked);
    }
  }

  function dispatchFieldEvents(el) {
    try {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } catch (_) {
      // Ignore event errors
    }
    try {
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (_) {
      // Ignore event errors
    }
    try {
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } catch (_) {
      // Ignore event errors
    }
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function findSelectOption(selectEl, rawValue) {
    const target = normalizeText(rawValue);
    const options = Array.from(selectEl.options || []);

    // 1. Exact value match
    const byValue = options.find((opt) => !opt.disabled && opt.value === String(rawValue));
    if (byValue) {
      return byValue;
    }

    // 2. Case-insensitive value or text match
    return (
      options.find(
        (opt) =>
          !opt.disabled &&
          (normalizeText(opt.value) === target || normalizeText(opt.textContent) === target)
      ) || null
    );
  }

  function fillField(field, extractedValue, displayValue) {
    if (!field || field.sensitive) {
      return {
        ok: false,
        error: "Sensitive fields cannot be auto-filled by FormSaathi."
      };
    }

    const el = field.element;
    if (!el || !el.isConnected) {
      return {
        ok: false,
        error: "Target form field is no longer available on the page."
      };
    }

    const type = String(field.type || "text").toLowerCase();

    if (type === "radio") {
      const radios = Array.isArray(field.elements) && field.elements.length > 0
        ? field.elements
        : [el];
      const target = normalizeText(extractedValue);
      const targetDisplay = normalizeText(displayValue);
      const match = radios.find((r) => {
        if (r.disabled) {
          return false;
        }
        const rVal = normalizeText(r.value);
        return rVal === target || (targetDisplay && rVal === targetDisplay);
      });

      if (!match) {
        return {
          ok: false,
          error: `Option "${displayValue || extractedValue}" was not found in radio group.`
        };
      }

      setNativeChecked(match, true);
      dispatchFieldEvents(match);
      return {
        ok: true,
        filledValue: match.value,
        displayValue: displayValue || match.value
      };
    }

    if (type === "checkbox") {
      const boolVal =
        typeof extractedValue === "boolean"
          ? extractedValue
          : normalizeText(extractedValue) === "true" || normalizeText(extractedValue) === "yes";
      setNativeChecked(el, boolVal);
      dispatchFieldEvents(el);
      if (field.required && !el.checked) {
        return {
          ok: false,
          error: "This checkbox is required and must be checked to continue."
        };
      }
      return {
        ok: true,
        filledValue: boolVal,
        displayValue: boolVal ? "Yes" : "No"
      };
    }

    if (type === "dropdown" || el.tagName.toLowerCase() === "select") {
      const option = findSelectOption(el, extractedValue);
      if (!option) {
        return {
          ok: false,
          error: `Option "${displayValue || extractedValue}" is not available in "${field.label}".`
        };
      }
      setNativeValue(el, option.value);
      dispatchFieldEvents(el);
      if (typeof el.checkValidity === "function" && !el.checkValidity()) {
        return {
          ok: false,
          error: el.validationMessage || "Selected option failed field validation."
        };
      }
      return {
        ok: true,
        filledValue: option.value,
        displayValue: option.textContent.trim() || option.value
      };
    }

    if (type === "number") {
      const numStr = String(extractedValue ?? "").trim();
      const num = Number(numStr);
      if (!numStr || Number.isNaN(num)) {
        return {
          ok: false,
          error: `"${extractedValue}" is not a valid number.`
        };
      }
      setNativeValue(el, numStr);
      dispatchFieldEvents(el);
      if (typeof el.checkValidity === "function" && !el.checkValidity()) {
        return {
          ok: false,
          error: el.validationMessage || "Number failed field constraints."
        };
      }
      return {
        ok: true,
        filledValue: numStr,
        displayValue: numStr
      };
    }

    // Text, textarea, date, email, tel, url
    const textVal = String(extractedValue ?? "").trim();
    if (!textVal && field.required) {
      return {
        ok: false,
        error: `"${field.label}" is required and cannot be empty.`
      };
    }

    setNativeValue(el, textVal);
    dispatchFieldEvents(el);
    if (typeof el.checkValidity === "function" && !el.checkValidity()) {
      return {
        ok: false,
        error: el.validationMessage || `Value failed validation for "${field.label}".`
      };
    }

    return {
      ok: true,
      filledValue: textVal,
      displayValue: displayValue || textVal
    };
  }

  window.FormSaathiFiller = {
    fillField
  };
})();
