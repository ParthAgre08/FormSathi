(() => {
  if (window.__formSaathiContentLoaded) {
    return;
  }
  window.__formSaathiContentLoaded = true;

  const STORAGE_KEY_LANGUAGE = "formsaathi_language";
  const HOST_ID = "formsaathi-widget-host";
  const HIGHLIGHT_STYLE_ID = "formsaathi-highlight-style";
  const DEFAULT_LANGUAGE = "mr-IN";
  const SUPPORTED_LANGUAGES = new Set(["mr-IN", "hi-IN"]);

  const STATES = {
    FORM_DETECTED: "FORM_DETECTED",
    LANGUAGE_SELECTION: "LANGUAGE_SELECTION",
    INTRODUCTION: "INTRODUCTION",
    AWAITING_CONSENT: "AWAITING_CONSENT",
    ASKING_QUESTION: "ASKING_QUESTION",
    WAITING_FOR_ANSWER: "WAITING_FOR_ANSWER",
    PAUSED: "PAUSED",
    COMPLETED: "COMPLETED",
    ERROR: "ERROR"
  };

  const STATE_BADGES = {
    FORM_DETECTED: { label: "Form detected", tone: "teal" },
    LANGUAGE_SELECTION: { label: "Language selected", tone: "teal" },
    INTRODUCTION: { label: "Introduction", tone: "teal" },
    AWAITING_CONSENT: { label: "Awaiting consent", tone: "teal" },
    ASKING_QUESTION: { label: "Speaking question", tone: "teal" },
    WAITING_FOR_ANSWER: { label: "Waiting for answer", tone: "teal" },
    PAUSED: { label: "Paused • Manual entry", tone: "amber" },
    COMPLETED: { label: "Completed", tone: "green" },
    ERROR: { label: "Error", tone: "red" }
  };

  const appState = {
    state: STATES.FORM_DETECTED,
    language: DEFAULT_LANGUAGE,
    minimized: false,
    dismissed: false,
    formMetadata: null,
    allFields: [],
    guidedFields: [],
    currentIndex: -1,
    currentSpokenText: "",
    errorMessage: "",
    lastRetryAction: null,
    highlightedEl: null,
    audio: null,
    audioUrl: null,
    requestId: 0
  };

  let shadowRoot = null;
  let hostEl = null;
  let observer = null;
  let scanDebounceTimer = null;

  function ensureHighlightStyles() {
    if (document.getElementById(HIGHLIGHT_STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = HIGHLIGHT_STYLE_ID;
    style.textContent = `
      .formsaathi-active-field {
        outline: 3px solid #0d9488 !important;
        outline-offset: 3px !important;
        box-shadow: 0 0 0 6px rgba(13, 148, 136, 0.18) !important;
        transition: outline-color 0.2s ease, box-shadow 0.2s ease !important;
      }
      .formsaathi-sensitive-field {
        outline: 3px solid #d97706 !important;
        outline-offset: 3px !important;
        box-shadow: 0 0 0 6px rgba(217, 119, 6, 0.2) !important;
        transition: outline-color 0.2s ease, box-shadow 0.2s ease !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function clearFieldHighlight() {
    if (appState.highlightedEl) {
      appState.highlightedEl.classList.remove(
        "formsaathi-active-field",
        "formsaathi-sensitive-field"
      );
      appState.highlightedEl = null;
    }
  }

  function highlightField(el, isSensitive) {
    clearFieldHighlight();
    if (!el || !el.isConnected) {
      return;
    }
    ensureHighlightStyles();
    el.classList.add(
      isSensitive ? "formsaathi-sensitive-field" : "formsaathi-active-field"
    );
    appState.highlightedEl = el;

    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (_) {
      // Ignore scroll failures on detached elements
    }
  }

  function stopCurrentAudio() {
    appState.requestId += 1;

    if (appState.audio) {
      appState.audio.pause();
      appState.audio.currentTime = 0;
      appState.audio = null;
    }

    if (appState.audioUrl) {
      URL.revokeObjectURL(appState.audioUrl);
      appState.audioUrl = null;
    }
  }

  function base64ToBlobUrl(base64, mimeType) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || "audio/wav" });
    return URL.createObjectURL(blob);
  }

  function requestBackendSpeech(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "FORMSAATHI_SPEAK", payload },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({
                ok: false,
                error: "FormSaathi extension background service is unavailable. Try reloading the page."
              });
              return;
            }
            resolve(
              response || {
                ok: false,
                error: "No response received from FormSaathi backend."
              }
            );
          }
        );
      } catch (_) {
        resolve({
          ok: false,
          error: "Unable to communicate with the FormSaathi background worker."
        });
      }
    });
  }

  async function speakPrompt(payload, { onReadyText, onEnded, onError }) {
    stopCurrentAudio();
    const requestId = appState.requestId;

    const result = await requestBackendSpeech(payload);
    if (requestId !== appState.requestId) {
      return;
    }

    if (!result.ok) {
      onError(result.error || "Voice request failed.");
      return;
    }

    if (result.spokenText && onReadyText) {
      onReadyText(result.spokenText);
    }

    try {
      const blobUrl = base64ToBlobUrl(result.audioBase64, result.mimeType);
      const audio = new Audio(blobUrl);
      appState.audio = audio;
      appState.audioUrl = blobUrl;

      audio.addEventListener("ended", () => {
        if (requestId !== appState.requestId || appState.audio !== audio) {
          return;
        }
        stopCurrentAudio();
        if (onEnded) {
          onEnded();
        }
      });

      audio.addEventListener("error", () => {
        if (requestId !== appState.requestId || appState.audio !== audio) {
          return;
        }
        stopCurrentAudio();
        onError("Failed to play generated audio.");
      });

      await audio.play();
    } catch (_) {
      if (requestId !== appState.requestId) {
        return;
      }
      stopCurrentAudio();
      onError("Audio playback was blocked or failed in this browser tab.");
    }
  }

  async function loadStoredLanguage() {
    try {
      if (!chrome.storage || !chrome.storage.local) {
        return DEFAULT_LANGUAGE;
      }
      const result = await chrome.storage.local.get([STORAGE_KEY_LANGUAGE]);
      const saved = result[STORAGE_KEY_LANGUAGE];
      return SUPPORTED_LANGUAGES.has(saved) ? saved : DEFAULT_LANGUAGE;
    } catch (_) {
      return DEFAULT_LANGUAGE;
    }
  }

  function saveStoredLanguage(lang) {
    if (!SUPPORTED_LANGUAGES.has(lang)) {
      return;
    }
    try {
      if (chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [STORAGE_KEY_LANGUAGE]: lang });
      }
    } catch (_) {
      // Ignore storage errors
    }
  }

  function setState(nextState, updates = {}) {
    appState.state = nextState;
    Object.assign(appState, updates);
    renderWidget();
  }

  function buildGuidedFields(fields) {
    return fields.filter((f) => f.sensitive || Boolean(f.fieldId));
  }

  function getFieldCounts(fields) {
    let supported = 0;
    let sensitive = 0;
    fields.forEach((f) => {
      if (f.sensitive) {
        sensitive += 1;
      } else if (f.fieldId) {
        supported += 1;
      }
    });
    return { total: fields.length, supported, sensitive };
  }

  function startIntroduction() {
    const formType = appState.formMetadata ? appState.formMetadata.formType : "generic";
    appState.lastRetryAction = startIntroduction;

    setState(STATES.INTRODUCTION, {
      currentSpokenText: "",
      errorMessage: ""
    });

    speakPrompt(
      {
        speech_type: "intro",
        form_type: formType,
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (appState.state === STATES.INTRODUCTION) {
            appState.currentSpokenText = text;
            renderWidget();
          }
        },
        onEnded: () => {
          if (appState.state === STATES.INTRODUCTION) {
            setState(STATES.AWAITING_CONSENT);
          }
        },
        onError: (message) => {
          setState(STATES.ERROR, { errorMessage: message });
        }
      }
    );
  }

  function handleConsentStart() {
    const guided = appState.guidedFields;
    const firstSupportedIdx = guided.findIndex((f) => !f.sensitive && f.fieldId);

    if (firstSupportedIdx === -1) {
      const firstSensitiveIdx = guided.findIndex((f) => f.sensitive);
      if (firstSensitiveIdx === -1) {
        setState(STATES.ERROR, {
          errorMessage:
            "No supported voice fields or sensitive fields were found on this form.",
          lastRetryAction: null
        });
        return;
      }
      presentFieldAtIndex(firstSensitiveIdx);
      return;
    }

    presentFieldAtIndex(firstSupportedIdx);
  }

  function presentFieldAtIndex(index) {
    const guided = appState.guidedFields;
    if (index < 0 || index >= guided.length) {
      stopCurrentAudio();
      clearFieldHighlight();
      setState(STATES.COMPLETED, {
        currentIndex: -1,
        currentSpokenText: "",
        errorMessage: ""
      });
      return;
    }

    const field = guided[index];
    appState.currentIndex = index;
    appState.lastRetryAction = () => presentFieldAtIndex(index);

    if (field.sensitive) {
      stopCurrentAudio();
      highlightField(field.element, true);
      setState(STATES.PAUSED, {
        currentSpokenText: "",
        errorMessage: ""
      });

      speakPrompt(
        {
          speech_type: "manual_entry",
          language_code: appState.language
        },
        {
          onReadyText: (text) => {
            if (appState.state === STATES.PAUSED && appState.currentIndex === index) {
              appState.currentSpokenText = text;
              renderWidget();
            }
          },
          onEnded: () => {
            // Stay in PAUSED until the user clicks Continue
          },
          onError: (message) => {
            // Keep manual-entry instructions visible even if TTS fails, or allow retry
            appState.errorMessage = message;
            renderWidget();
          }
        }
      );
      return;
    }

    highlightField(field.element, false);
    setState(STATES.ASKING_QUESTION, {
      currentSpokenText: "",
      errorMessage: ""
    });

    speakPrompt(
      {
        speech_type: "field",
        field_id: field.fieldId,
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (
            appState.state === STATES.ASKING_QUESTION &&
            appState.currentIndex === index
          ) {
            appState.currentSpokenText = text;
            renderWidget();
          }
        },
        onEnded: () => {
          if (
            appState.state === STATES.ASKING_QUESTION &&
            appState.currentIndex === index
          ) {
            setState(STATES.WAITING_FOR_ANSWER);
          }
        },
        onError: (message) => {
          setState(STATES.ERROR, { errorMessage: message });
        }
      }
    );
  }

  function advanceToNextField() {
    stopCurrentAudio();
    presentFieldAtIndex(appState.currentIndex + 1);
  }

  function cancelToReadyState() {
    stopCurrentAudio();
    clearFieldHighlight();
    setState(STATES.FORM_DETECTED, {
      currentIndex: -1,
      currentSpokenText: "",
      errorMessage: "",
      lastRetryAction: null
    });
  }

  function dismissWidget() {
    stopCurrentAudio();
    clearFieldHighlight();
    appState.dismissed = true;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (hostEl && hostEl.isConnected) {
      hostEl.remove();
    }
    hostEl = null;
    shadowRoot = null;
  }

  function getWidgetStyles() {
    return `
      :host {
        all: initial;
        position: fixed;
        right: 20px;
        bottom: 20px;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #0f172a;
      }

      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
      }

      .fs-card {
        width: min(368px, calc(100vw - 24px));
        max-height: calc(100vh - 32px);
        display: flex;
        flex-direction: column;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 16px;
        box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16);
        overflow: hidden;
      }

      .fs-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 12px 14px;
        background: linear-gradient(135deg, #0f766e 0%, #0d9488 100%);
        color: #ffffff;
      }

      .fs-brand {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      .fs-logo {
        width: 32px;
        height: 32px;
        border-radius: 9px;
        background: rgba(255, 255, 255, 0.2);
        border: 1px solid rgba(255, 255, 255, 0.3);
        color: #ffffff;
        font-size: 13px;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .fs-brand-text {
        min-width: 0;
      }

      .fs-title {
        font-size: 15px;
        font-weight: 700;
        line-height: 1.2;
      }

      .fs-subtitle {
        font-size: 11px;
        color: #ccfbf1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .fs-header-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      .fs-icon-btn {
        width: 28px;
        height: 28px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
        font-size: 15px;
        font-weight: 700;
        line-height: 1;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: background-color 0.15s ease;
      }

      .fs-icon-btn:hover {
        background: rgba(255, 255, 255, 0.26);
      }

      .fs-body {
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow-y: auto;
      }

      .fs-pill-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .fs-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.02em;
      }

      .fs-pill-teal {
        background: #f0fdfa;
        color: #0f766e;
        border: 1px solid #99f6e4;
      }

      .fs-pill-amber {
        background: #fffbeb;
        color: #b45309;
        border: 1px solid #fde68a;
      }

      .fs-pill-green {
        background: #ecfdf5;
        color: #15803d;
        border: 1px solid #bbf7d0;
      }

      .fs-pill-red {
        background: #fef2f2;
        color: #b91c1c;
        border: 1px solid #fecaca;
      }

      .fs-progress {
        font-size: 12px;
        font-weight: 600;
        color: #64748b;
      }

      .fs-form-box {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 10px 12px;
      }

      .fs-form-label {
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: #64748b;
        margin-bottom: 3px;
      }

      .fs-form-title {
        font-size: 14px;
        font-weight: 700;
        color: #0f172a;
        line-height: 1.35;
        word-break: break-word;
      }

      .fs-form-meta {
        margin-top: 5px;
        font-size: 12px;
        color: #475569;
      }

      .fs-lang-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      .fs-lang-label {
        font-size: 13px;
        font-weight: 600;
        color: #334155;
      }

      .fs-select {
        flex: 1;
        max-width: 190px;
        padding: 7px 10px;
        font-size: 13px;
        font-weight: 500;
        color: #0f172a;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        cursor: pointer;
      }

      .fs-select:focus {
        outline: none;
        border-color: #0f766e;
        box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.14);
      }

      .fs-prompt-box {
        background: #f0fdfa;
        border: 1px solid #99f6e4;
        border-radius: 12px;
        padding: 12px;
      }

      .fs-prompt-box.amber {
        background: #fffbeb;
        border-color: #fde68a;
      }

      .fs-prompt-box.red {
        background: #fef2f2;
        border-color: #fecaca;
      }

      .fs-prompt-box.green {
        background: #ecfdf5;
        border-color: #bbf7d0;
      }

      .fs-field-name {
        font-size: 12px;
        font-weight: 700;
        color: #0f766e;
        margin-bottom: 5px;
      }

      .fs-prompt-box.amber .fs-field-name {
        color: #b45309;
      }

      .fs-prompt-text {
        font-size: 15px;
        font-weight: 600;
        color: #0f172a;
        line-height: 1.45;
      }

      .fs-helper-text {
        margin-top: 6px;
        font-size: 12px;
        color: #475569;
        line-height: 1.4;
      }

      .fs-inline-error {
        font-size: 12px;
        color: #b91c1c;
        background: #fef2f2;
        border: 1px solid #fecaca;
        border-radius: 8px;
        padding: 8px 10px;
      }

      .fs-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }

      .fs-btn {
        flex: 1;
        min-width: 96px;
        padding: 9px 12px;
        font-size: 13px;
        font-weight: 600;
        border-radius: 10px;
        cursor: pointer;
        border: 1px solid transparent;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }

      .fs-btn-primary {
        background: #0f766e;
        color: #ffffff;
      }

      .fs-btn-primary:hover {
        background: #115e59;
      }

      .fs-btn-secondary {
        background: #ffffff;
        color: #334155;
        border-color: #cbd5e1;
      }

      .fs-btn-secondary:hover {
        background: #f8fafc;
      }

      .fs-btn-compact {
        flex: 0 0 auto;
        min-width: auto;
        padding: 9px 11px;
      }

      .fs-minimized-pill {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px 8px 12px;
        background: #ffffff;
        border: 1px solid #0d9488;
        border-radius: 999px;
        box-shadow: 0 10px 26px rgba(15, 23, 42, 0.16);
      }

      .fs-min-logo {
        width: 26px;
        height: 26px;
        border-radius: 50%;
        background: #0f766e;
        color: #ffffff;
        font-size: 11px;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .fs-min-text {
        font-size: 13px;
        font-weight: 700;
        color: #0f172a;
      }

      .fs-min-btn {
        border: none;
        background: #f0fdfa;
        color: #0f766e;
        border-radius: 999px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }

      .fs-min-close {
        border: none;
        background: #f1f5f9;
        color: #475569;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
      }

      @media (max-width: 480px) {
        :host {
          right: 12px;
          bottom: 12px;
        }
      }
    `;
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  }

  function renderWidget() {
    if (!shadowRoot) {
      return;
    }

    shadowRoot.innerHTML = "";
    const styleEl = document.createElement("style");
    styleEl.textContent = getWidgetStyles();
    shadowRoot.appendChild(styleEl);

    if (appState.minimized) {
      const pill = createEl("div", "fs-minimized-pill");
      pill.appendChild(createEl("span", "fs-min-logo", "FS"));
      pill.appendChild(createEl("span", "fs-min-text", "FormSaathi"));

      const expandBtn = createEl("button", "fs-min-btn", "Open");
      expandBtn.type = "button";
      expandBtn.addEventListener("click", () => {
        appState.minimized = false;
        renderWidget();
      });

      const closeBtn = createEl("button", "fs-min-close", "×");
      closeBtn.type = "button";
      closeBtn.title = "Close FormSaathi";
      closeBtn.setAttribute("aria-label", "Close FormSaathi");
      closeBtn.addEventListener("click", dismissWidget);

      pill.appendChild(expandBtn);
      pill.appendChild(closeBtn);
      shadowRoot.appendChild(pill);
      return;
    }

    const card = createEl("section", "fs-card");
    card.setAttribute("aria-label", "FormSaathi Assistant");

    // Header
    const header = createEl("header", "fs-header");
    const brand = createEl("div", "fs-brand");
    brand.appendChild(createEl("div", "fs-logo", "FS"));

    const brandText = createEl("div", "fs-brand-text");
    brandText.appendChild(createEl("div", "fs-title", "FormSaathi"));
    brandText.appendChild(createEl("div", "fs-subtitle", "Conversational Form Assistant"));
    brand.appendChild(brandText);

    const headerActions = createEl("div", "fs-header-actions");
    const minBtn = createEl("button", "fs-icon-btn", "−");
    minBtn.type = "button";
    minBtn.title = "Minimize";
    minBtn.setAttribute("aria-label", "Minimize FormSaathi");
    minBtn.addEventListener("click", () => {
      appState.minimized = true;
      renderWidget();
    });

    const closeBtn = createEl("button", "fs-icon-btn", "×");
    closeBtn.type = "button";
    closeBtn.title = "Close";
    closeBtn.setAttribute("aria-label", "Close FormSaathi");
    closeBtn.addEventListener("click", dismissWidget);

    headerActions.appendChild(minBtn);
    headerActions.appendChild(closeBtn);
    header.appendChild(brand);
    header.appendChild(headerActions);
    card.appendChild(header);

    // Body
    const body = createEl("div", "fs-body");
    const badgeInfo = STATE_BADGES[appState.state] || STATE_BADGES.FORM_DETECTED;

    const pillRow = createEl("div", "fs-pill-row");
    pillRow.appendChild(
      createEl("span", `fs-pill fs-pill-${badgeInfo.tone}`, badgeInfo.label)
    );

    if (
      (appState.state === STATES.ASKING_QUESTION ||
        appState.state === STATES.WAITING_FOR_ANSWER ||
        appState.state === STATES.PAUSED) &&
      appState.guidedFields.length > 0 &&
      appState.currentIndex >= 0
    ) {
      pillRow.appendChild(
        createEl(
          "span",
          "fs-progress",
          `Step ${appState.currentIndex + 1} of ${appState.guidedFields.length}`
        )
      );
    }
    body.appendChild(pillRow);

    renderStateBody(body);
    card.appendChild(body);
    shadowRoot.appendChild(card);
  }

  function renderFormSummaryBox(body) {
    const counts = getFieldCounts(appState.allFields);
    const formBox = createEl("div", "fs-form-box");
    formBox.appendChild(createEl("div", "fs-form-label", "Detected Form"));
    formBox.appendChild(
      createEl(
        "div",
        "fs-form-title",
        appState.formMetadata ? appState.formMetadata.title : "Web Form"
      )
    );
    formBox.appendChild(
      createEl(
        "div",
        "fs-form-meta",
        `${counts.total} fields detected • ${counts.supported} voice-guided • ${counts.sensitive} manual-only`
      )
    );
    body.appendChild(formBox);
  }

  function renderLanguageSelector(body) {
    const langRow = createEl("div", "fs-lang-row");
    const label = createEl("label", "fs-lang-label", "Language");
    label.setAttribute("for", "fs-lang-select");

    const select = createEl("select", "fs-select");
    select.id = "fs-lang-select";

    const mrOpt = createEl("option", null, "Marathi (मराठी)");
    mrOpt.value = "mr-IN";
    const hiOpt = createEl("option", null, "Hindi (हिन्दी)");
    hiOpt.value = "hi-IN";

    select.appendChild(mrOpt);
    select.appendChild(hiOpt);
    select.value = appState.language;

    select.addEventListener("change", (event) => {
      const nextLang = event.target.value;
      if (!SUPPORTED_LANGUAGES.has(nextLang)) {
        return;
      }
      saveStoredLanguage(nextLang);
      setState(STATES.LANGUAGE_SELECTION, { language: nextLang });
    });

    langRow.appendChild(label);
    langRow.appendChild(select);
    body.appendChild(langRow);
  }

  function renderStateBody(body) {
    switch (appState.state) {
      case STATES.FORM_DETECTED:
      case STATES.LANGUAGE_SELECTION: {
        renderFormSummaryBox(body);
        renderLanguageSelector(body);

        const actions = createEl("div", "fs-actions");
        const startBtn = createEl("button", "fs-btn fs-btn-primary", "Start Assistance");
        startBtn.type = "button";
        startBtn.addEventListener("click", startIntroduction);

        const dismissBtn = createEl("button", "fs-btn fs-btn-secondary", "Dismiss");
        dismissBtn.type = "button";
        dismissBtn.addEventListener("click", dismissWidget);

        actions.appendChild(startBtn);
        actions.appendChild(dismissBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.INTRODUCTION: {
        renderFormSummaryBox(body);

        const promptBox = createEl("div", "fs-prompt-box");
        promptBox.appendChild(
          createEl(
            "div",
            "fs-prompt-text",
            appState.currentSpokenText || "Loading form introduction..."
          )
        );
        promptBox.appendChild(
          createEl("div", "fs-helper-text", "Speaking introduction via Bulbul v3...")
        );
        body.appendChild(promptBox);

        const actions = createEl("div", "fs-actions");
        const skipBtn = createEl("button", "fs-btn fs-btn-primary", "Continue");
        skipBtn.type = "button";
        skipBtn.addEventListener("click", () => {
          stopCurrentAudio();
          setState(STATES.AWAITING_CONSENT);
        });

        const cancelBtn = createEl("button", "fs-btn fs-btn-secondary", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", cancelToReadyState);

        actions.appendChild(skipBtn);
        actions.appendChild(cancelBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.AWAITING_CONSENT: {
        renderFormSummaryBox(body);

        const promptBox = createEl("div", "fs-prompt-box");
        promptBox.appendChild(
          createEl(
            "div",
            "fs-prompt-text",
            appState.currentSpokenText || "Would you like help filling out this form?"
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            "Choose Start to begin step-by-step voice questions, or Cancel to pause."
          )
        );
        body.appendChild(promptBox);

        const actions = createEl("div", "fs-actions");
        const startBtn = createEl("button", "fs-btn fs-btn-primary", "Start");
        startBtn.type = "button";
        startBtn.addEventListener("click", handleConsentStart);

        const cancelBtn = createEl("button", "fs-btn fs-btn-secondary", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", cancelToReadyState);

        actions.appendChild(startBtn);
        actions.appendChild(cancelBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.ASKING_QUESTION:
      case STATES.WAITING_FOR_ANSWER: {
        const field = appState.guidedFields[appState.currentIndex];
        const promptBox = createEl("div", "fs-prompt-box");
        promptBox.appendChild(
          createEl(
            "div",
            "fs-field-name",
            field ? `Field: ${field.label}` : "Current Question"
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-prompt-text",
            appState.currentSpokenText || "Loading question..."
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            appState.state === STATES.ASKING_QUESTION
              ? "Playing voice question. Click Next when ready."
              : "Fill the highlighted field on the page, then click Next."
          )
        );
        body.appendChild(promptBox);

        const actions = createEl("div", "fs-actions");
        const replayBtn = createEl("button", "fs-btn fs-btn-secondary fs-btn-compact", "🔊 Replay");
        replayBtn.type = "button";
        replayBtn.addEventListener("click", () => {
          presentFieldAtIndex(appState.currentIndex);
        });

        const nextBtn = createEl("button", "fs-btn fs-btn-primary", "Next");
        nextBtn.type = "button";
        nextBtn.addEventListener("click", advanceToNextField);

        const cancelBtn = createEl("button", "fs-btn fs-btn-secondary fs-btn-compact", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", cancelToReadyState);

        actions.appendChild(replayBtn);
        actions.appendChild(nextBtn);
        actions.appendChild(cancelBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.PAUSED: {
        const field = appState.guidedFields[appState.currentIndex];
        const promptBox = createEl("div", "fs-prompt-box amber");
        promptBox.appendChild(
          createEl(
            "div",
            "fs-field-name",
            `🔒 Sensitive Field: ${field ? field.label : "Manual Entry"}`
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-prompt-text",
            appState.currentSpokenText ||
              "Please fill this sensitive field manually."
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            "Sensitive inputs (Aadhaar, PAN, OTP, password, bank details) are never read or spoken. Enter it directly in the highlighted field, then click Continue."
          )
        );
        body.appendChild(promptBox);

        if (appState.errorMessage) {
          body.appendChild(createEl("div", "fs-inline-error", appState.errorMessage));
        }

        const actions = createEl("div", "fs-actions");
        const continueBtn = createEl("button", "fs-btn fs-btn-primary", "Continue");
        continueBtn.type = "button";
        continueBtn.addEventListener("click", advanceToNextField);

        const cancelBtn = createEl("button", "fs-btn fs-btn-secondary fs-btn-compact", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", cancelToReadyState);

        actions.appendChild(continueBtn);
        actions.appendChild(cancelBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.COMPLETED: {
        const promptBox = createEl("div", "fs-prompt-box green");
        promptBox.appendChild(
          createEl("div", "fs-prompt-text", "All guided fields completed!")
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            "Please review your entries on the form and submit when ready."
          )
        );
        body.appendChild(promptBox);

        const actions = createEl("div", "fs-actions");
        const restartBtn = createEl("button", "fs-btn fs-btn-primary", "Start Over");
        restartBtn.type = "button";
        restartBtn.addEventListener("click", startIntroduction);

        const closeBtn = createEl("button", "fs-btn fs-btn-secondary", "Close");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", dismissWidget);

        actions.appendChild(restartBtn);
        actions.appendChild(closeBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.ERROR: {
        const promptBox = createEl("div", "fs-prompt-box red");
        promptBox.appendChild(
          createEl(
            "div",
            "fs-prompt-text",
            appState.errorMessage || "An unexpected error occurred."
          )
        );
        body.appendChild(promptBox);

        const actions = createEl("div", "fs-actions");
        if (typeof appState.lastRetryAction === "function") {
          const retryBtn = createEl("button", "fs-btn fs-btn-primary", "Retry");
          retryBtn.type = "button";
          retryBtn.addEventListener("click", appState.lastRetryAction);
          actions.appendChild(retryBtn);
        }

        const backBtn = createEl("button", "fs-btn fs-btn-secondary", "Back");
        backBtn.type = "button";
        backBtn.addEventListener("click", cancelToReadyState);
        actions.appendChild(backBtn);
        body.appendChild(actions);
        break;
      }
    }
  }

  function mountWidget(scanResult) {
    if (appState.dismissed || document.getElementById(HOST_ID)) {
      return;
    }

    appState.formMetadata = scanResult.formMetadata;
    appState.allFields = scanResult.fields;
    appState.guidedFields = buildGuidedFields(scanResult.fields);
    appState.state = STATES.FORM_DETECTED;

    hostEl = document.createElement("div");
    hostEl.id = HOST_ID;
    shadowRoot = hostEl.attachShadow({ mode: "open" });

    (document.body || document.documentElement).appendChild(hostEl);
    renderWidget();
  }

  async function evaluatePageForForms() {
    if (appState.dismissed || !window.FormSaathiDetector) {
      return;
    }

    if (document.getElementById(HOST_ID)) {
      return;
    }

    const scanResult = window.FormSaathiDetector.scanPageForms();
    if (!scanResult || !scanResult.hasMeaningfulForm) {
      return;
    }

    appState.language = await loadStoredLanguage();
    if (appState.dismissed || document.getElementById(HOST_ID)) {
      return;
    }

    mountWidget(scanResult);
  }

  function observeDynamicForms() {
    if (observer || !document.body) {
      return;
    }

    observer = new MutationObserver((mutations) => {
      if (appState.dismissed || document.getElementById(HOST_ID)) {
        return;
      }

      const relevant = mutations.some((mutation) => {
        if (mutation.target && mutation.target.id === HOST_ID) {
          return false;
        }
        return mutation.addedNodes && mutation.addedNodes.length > 0;
      });

      if (!relevant) {
        return;
      }

      clearTimeout(scanDebounceTimer);
      scanDebounceTimer = setTimeout(() => {
        evaluatePageForForms();
      }, 350);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  function setupStorageSync() {
    try {
      if (!chrome.storage || !chrome.storage.onChanged) {
        return;
      }
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local" || !changes[STORAGE_KEY_LANGUAGE]) {
          return;
        }
        const nextLang = changes[STORAGE_KEY_LANGUAGE].newValue;
        if (SUPPORTED_LANGUAGES.has(nextLang) && appState.language !== nextLang) {
          appState.language = nextLang;
          if (shadowRoot) {
            renderWidget();
          }
        }
      });
    } catch (_) {
      // Ignore storage listener issues
    }
  }

  setupStorageSync();
  evaluatePageForForms();
  observeDynamicForms();
})();
