(() => {
  if (window.__formSaathiContentLoaded) {
    return;
  }
  window.__formSaathiContentLoaded = true;

  const STORAGE_KEY_LANGUAGE = "formsaathi_language";
  const HOST_ID = "formsaathi-widget-host";
  const HIGHLIGHT_STYLE_ID = "formsaathi-highlight-style";
  const DEFAULT_LANGUAGE = "mr-IN";
  const SUPPORTED_LANGUAGES = new Set(["mr-IN", "hi-IN", "en-IN"]);
  const MAX_AUTO_CLARIFY_RETRIES = 2;
  const RECORDING_CONFIG = Object.freeze({
    maxDurationMs: 15000,
    silenceDurationMs: 1600,
    noSpeechTimeoutMs: 7000
  });

  const STATES = {
    IDLE: "IDLE",
    SPEAKING: "SPEAKING",
    LISTENING: "LISTENING",
    TRANSCRIBING: "TRANSCRIBING",
    EXTRACTING: "EXTRACTING",
    FILLING: "FILLING",
    CLARIFICATION_REQUIRED: "CLARIFICATION_REQUIRED",
    SENSITIVE_MANUAL_ENTRY: "SENSITIVE_MANUAL_ENTRY",
    PAUSED: "PAUSED",
    COMPLETED: "COMPLETED",
    ERROR: "ERROR"
  };

  const STATE_BADGES = {
    IDLE: { label: "Form detected", tone: "teal" },
    SPEAKING: { label: "Speaking", tone: "teal" },
    LISTENING: { label: "Listening", tone: "emerald" },
    TRANSCRIBING: { label: "Processing answer", tone: "teal" },
    EXTRACTING: { label: "Processing answer", tone: "teal" },
    FILLING: { label: "Successfully filled", tone: "green" },
    CLARIFICATION_REQUIRED: { label: "Clarification required", tone: "amber" },
    SENSITIVE_MANUAL_ENTRY: { label: "Sensitive field — manual entry required", tone: "amber" },
    PAUSED: { label: "Paused", tone: "slate" },
    COMPLETED: { label: "Completed • Ready for review", tone: "green" },
    ERROR: { label: "Error", tone: "red" }
  };

  const appState = {
    state: STATES.IDLE,
    language: DEFAULT_LANGUAGE,
    minimized: false,
    dismissed: false,
    formMetadata: null,
    allFields: [],
    guidedFields: [],
    currentIndex: -1,
    currentSpokenText: "",
    lastTranscript: "",
    lastFilledValue: "",
    lastFilledLabel: "",
    clarificationReason: "",
    errorMessage: "",
    manualFallbackActive: false,
    reviewEditMode: false,
    autoClarifyCount: 0,
    filledSummary: [],
    highlightedEl: null,
    audio: null,
    audioUrl: null,
    recordingSession: null,
    recordingActive: false,
    speechDetected: false,
    speechDetectionAvailable: true,
    micPermissionGranted: false,
    sensitiveMicListening: false,
    sensitiveRecordingActive: false,
    audioPlaying: false,
    startingConversation: false,
    sessionEpoch: 0,
    echoGuardTimer: null,
    lastRetryAction: null,
    lastQuestionText: "",
    conversationHistory: [],
    historyExpanded: false
  };

  let shadowRoot = null;
  let hostEl = null;
  let observer = null;
  let scanDebounceTimer = null;
  let nextRequestId = 0;
  const pendingRequestIds = new Set();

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

  function clearEchoGuard() {
    if (appState.echoGuardTimer) {
      clearTimeout(appState.echoGuardTimer);
      appState.echoGuardTimer = null;
    }
  }

  function cancelRecording() {
    clearEchoGuard();
    appState.sensitiveMicListening = false;
    appState.sensitiveRecordingActive = false;
    if (appState.recordingSession) {
      appState.recordingSession.cancel();
      appState.recordingSession = null;
    }
    if (window.FormSaathiRecorder) {
      window.FormSaathiRecorder.cancelActiveRecording();
    }
  }

  function stopCurrentAudio() {
    appState.sessionEpoch += 1;
    appState.audioPlaying = false;
    pendingRequestIds.forEach((requestId) => {
      try {
        chrome.runtime.sendMessage(
          { type: "FORMSAATHI_CANCEL_REQUEST", requestId },
          () => void chrome.runtime.lastError
        );
      } catch (_) {
        // The extension may be reloading while the page is being closed.
      }
    });
    pendingRequestIds.clear();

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

  function stopAllAsyncOperations() {
    cancelRecording();
    stopCurrentAudio();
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

  function sendRuntimeMessage(type, payload) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${++nextRequestId}-${Math.random().toString(36).slice(2)}`;
      pendingRequestIds.add(requestId);
      try {
        chrome.runtime.sendMessage({ type, payload, requestId }, (response) => {
          pendingRequestIds.delete(requestId);
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              error:
                "FormSaathi extension background service is unavailable. Try reloading the page."
            });
            return;
          }
          resolve(
            response || {
              ok: false,
              error: "No response received from FormSaathi backend."
            }
          );
        });
      } catch (_) {
        pendingRequestIds.delete(requestId);
        resolve({
          ok: false,
          error: "Unable to communicate with the FormSaathi background worker."
        });
      }
    });
  }

  async function speakPrompt(payload, { onReadyText, onStarted, onEnded, onError }) {
    // Always guarantee recording is stopped before any speech plays
    cancelRecording();
    stopCurrentAudio();
    const epoch = appState.sessionEpoch;

    const result = await sendRuntimeMessage("FORMSAATHI_SPEAK", payload);
    if (epoch !== appState.sessionEpoch) {
      return;
    }

    if (!result.ok) {
      if (onError) {
        onError(result.error || "Voice request failed.");
      }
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
        if (epoch !== appState.sessionEpoch || appState.audio !== audio) {
          return;
        }
        if (appState.audioUrl) {
          URL.revokeObjectURL(appState.audioUrl);
          appState.audioUrl = null;
        }
        appState.audio = null;
        appState.audioPlaying = false;
        renderWidget();
        if (onEnded) {
          onEnded();
        }
      });

      audio.addEventListener("error", () => {
        if (epoch !== appState.sessionEpoch || appState.audio !== audio) {
          return;
        }
        stopCurrentAudio();
        appState.audioPlaying = false;
        if (onError) {
          onError("Failed to play generated audio.");
        }
      });

      await audio.play();
      if (epoch === appState.sessionEpoch && appState.audio === audio) {
        appState.audioPlaying = true;
        if (onStarted) {
          onStarted();
        }
        renderWidget();
      }
    } catch (_) {
      if (epoch !== appState.sessionEpoch) {
        return;
      }
      stopCurrentAudio();
      if (onError) {
        onError("Audio playback was blocked or failed in this browser tab.");
      }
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
    if (nextState !== STATES.LISTENING && nextState !== STATES.SENSITIVE_MANUAL_ENTRY) {
      appState.recordingActive = false;
      appState.speechDetected = false;
    }
    Object.assign(appState, updates);
    renderWidget();
  }

  function addHistoryEntry(role, text) {
    const field = appState.guidedFields[appState.currentIndex];
    if (!text || (field && field.sensitive)) {
      return;
    }
    appState.conversationHistory.push({ role, text: String(text) });
    renderWidget();
  }

  function addSensitiveHistoryEntry(text) {
    appState.conversationHistory.push({ role: "sensitive", text });
    renderWidget();
  }

  function buildGuidedFields(fields) {
    const supportedTypes = new Set([
      "text",
      "number",
      "textarea",
      "dropdown",
      "radio",
      "checkbox",
      "date",
      "email",
      "tel",
      "url"
    ]);
    return fields.filter((f) => f.sensitive || supportedTypes.has(f.type) || Boolean(f.fieldId));
  }

  function getFieldCounts(fields) {
    let voiceGuided = 0;
    let sensitive = 0;
    fields.forEach((f) => {
      if (f.sensitive) {
        sensitive += 1;
      } else {
        voiceGuided += 1;
      }
    });
    return { total: fields.length, voiceGuided, sensitive };
  }

  function serializeFieldForBackend(field) {
    if (!field || field.sensitive) {
      return null;
    }
    return {
      label: field.label,
      type: field.type,
      sensitive: false,
      field_id: field.fieldId || null,
      required: Boolean(field.required),
      min: field.min ?? null,
      max: field.max ?? null,
      step: field.step ?? null,
      options: Array.isArray(field.options) ? field.options : []
    };
  }

  function buildKeytermsForField(field) {
    if (!field || field.sensitive || !Array.isArray(field.options)) {
      return [];
    }
    return field.options
      .map((opt) => (opt && (opt.text || opt.value)) || "")
      .filter(Boolean)
      .slice(0, 50);
  }

  function refreshDetectedFields() {
    if (!window.FormSaathiDetector) {
      return false;
    }
    const scanResult = window.FormSaathiDetector.scanPageForms();
    if (!scanResult || !scanResult.hasMeaningfulForm) {
      return false;
    }
    appState.formMetadata = scanResult.formMetadata;
    appState.allFields = scanResult.fields;
    appState.guidedFields = buildGuidedFields(scanResult.fields);
    return true;
  }

  async function startConversation() {
    if (
      appState.startingConversation ||
      appState.state === STATES.SPEAKING ||
      appState.state === STATES.LISTENING ||
      appState.state === STATES.TRANSCRIBING ||
      appState.state === STATES.EXTRACTING ||
      appState.state === STATES.FILLING
    ) {
      return;
    }

    stopAllAsyncOperations();
    const startEpoch = appState.sessionEpoch;
    appState.startingConversation = true;
    appState.conversationHistory = [];
    appState.historyExpanded = false;
    renderWidget();

    try {
      const hasFields = refreshDetectedFields();

      if (!hasFields || !appState.guidedFields || appState.guidedFields.length === 0) {
        setState(STATES.ERROR, {
          errorMessage: "No fillable or sensitive fields were found on this form.",
          lastRetryAction: null
        });
        return;
      }

      appState.filledSummary = appState.guidedFields.map((f) => ({
        label: f.label,
        fieldId: f.fieldId || null,
        type: f.type,
        sensitive: Boolean(f.sensitive),
        filled: false,
        manualHandled: false,
        displayValue: ""
      }));
      appState.reviewEditMode = false;
      appState.manualFallbackActive = false;
      appState.autoClarifyCount = 0;
      appState.currentIndex = 0;

      // Request mic permission inside the explicit user click before TTS starts.
      if (!window.FormSaathiRecorder) {
        setState(STATES.ERROR, {
          errorMessage: "The microphone recorder is unavailable. Retry or use Manual Entry.",
          lastRetryAction: startConversation
        });
        return;
      }

      const perm = await window.FormSaathiRecorder.requestMicrophonePermission();
      if (startEpoch !== appState.sessionEpoch || appState.dismissed) {
        return;
      }
      if (!perm.ok) {
        appState.micPermissionGranted = false;
        setState(STATES.ERROR, {
          errorMessage: perm.error || "Microphone access was denied. Use Manual Entry or retry.",
          lastRetryAction: startConversation
        });
        return;
      }
      appState.micPermissionGranted = true;

      presentFieldAtIndex(0);
    } finally {
      appState.startingConversation = false;
      renderWidget();
    }
  }

  function playFormIntroduction() {
    if (appState.state !== STATES.IDLE) {
      return;
    }
    const formType = appState.formMetadata ? appState.formMetadata.formType : "generic";
    setState(STATES.SPEAKING, {
      currentSpokenText: "",
      errorMessage: "",
      lastRetryAction: playFormIntroduction
    });

    speakPrompt(
      {
        speech_type: "intro",
        form_type: formType,
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (appState.state === STATES.SPEAKING) {
            appState.currentSpokenText = text;
            renderWidget();
          }
        },
        onEnded: () => {
          if (appState.state === STATES.SPEAKING) {
            setState(STATES.IDLE);
          }
        },
        onError: (msg) => {
          setState(STATES.ERROR, {
            errorMessage: msg,
            lastRetryAction: playFormIntroduction
          });
        }
      }
    );
  }

  function presentFieldAtIndex(index) {
    stopAllAsyncOperations();

    if (index < 0 || index >= appState.guidedFields.length) {
      enterCompletedReview(true);
      return;
    }

    const field = appState.guidedFields[index];
    appState.currentIndex = index;
    appState.lastTranscript = "";
    appState.lastFilledValue = "";
    appState.lastFilledLabel = "";
    appState.lastQuestionText = "";
    appState.clarificationReason = "";
    appState.errorMessage = "";
    appState.manualFallbackActive = false;
    appState.autoClarifyCount = 0;
    appState.lastRetryAction = () => presentFieldAtIndex(index);

    if (field.sensitive) {
      enterSensitiveManualEntry(index);
      return;
    }

    highlightField(field.element, false);
    setState(STATES.SPEAKING, {
      currentSpokenText: ""
    });

    speakPrompt(
      {
        speech_type: "field",
        field_id: field.fieldId || "",
        field_label: field.label,
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (appState.state === STATES.SPEAKING && appState.currentIndex === index) {
            appState.currentSpokenText = text;
            appState.lastQuestionText = text;
            addHistoryEntry("assistant", text);
            renderWidget();
          }
        },
        onEnded: () => {
          if (appState.state !== STATES.SPEAKING || appState.currentIndex !== index) {
            return;
          }
          scheduleListeningAfterSpeech(index);
        },
        onError: (msg) => {
          setState(STATES.ERROR, {
            errorMessage: msg,
            lastRetryAction: () => presentFieldAtIndex(index)
          });
        }
      }
    );
  }

  function scheduleListeningAfterSpeech(index) {
    clearEchoGuard();
    const epoch = appState.sessionEpoch;
    appState.echoGuardTimer = setTimeout(() => {
      appState.echoGuardTimer = null;
      if (
        epoch !== appState.sessionEpoch ||
        appState.currentIndex !== index ||
        appState.state === STATES.PAUSED ||
        appState.state === STATES.IDLE
      ) {
        return;
      }
      const field = appState.guidedFields[index];
      if (!field || field.sensitive) {
        return;
      }
      startListeningForCurrentField();
    }, 220);
  }

  function updateMicMeter(level) {
    if (!shadowRoot) {
      return;
    }
    const bar = shadowRoot.getElementById("fs-mic-meter-fill");
    if (bar) {
      const pct = Math.max(6, Math.min(100, Math.round(level * 100)));
      bar.style.width = `${pct}%`;
    }
  }

  async function startListeningForCurrentField() {
    const index = appState.currentIndex;
    const field = appState.guidedFields[index];
    if (!field || field.sensitive || !window.FormSaathiRecorder) {
      return;
    }
    if (appState.state === STATES.LISTENING) {
      return;
    }
    if (appState.audio && appState.state !== STATES.CLARIFICATION_REQUIRED) {
      return;
    }
    if (appState.audio) {
      stopCurrentAudio();
    }

    cancelRecording();
    const epoch = appState.sessionEpoch;
    setState(STATES.LISTENING, {
      errorMessage: "",
      clarificationReason: "",
      manualFallbackActive: false,
      recordingActive: false,
      speechDetected: false,
      speechDetectionAvailable: true
    });

    const session = window.FormSaathiRecorder.startRecording({
      ...RECORDING_CONFIG,
      onLevel: updateMicMeter,
      onRecordingStarted: () => {
        if (epoch === appState.sessionEpoch && appState.state === STATES.LISTENING) {
          appState.recordingActive = true;
          renderWidget();
        }
      },
      onSpeechDetected: () => {
        if (epoch === appState.sessionEpoch && appState.state === STATES.LISTENING) {
          appState.speechDetected = true;
          renderWidget();
        }
      },
      onDetectionUnavailable: () => {
        if (epoch === appState.sessionEpoch && appState.state === STATES.LISTENING) {
          appState.speechDetectionAvailable = false;
          renderWidget();
        }
      }
    });
    appState.recordingSession = session;

    const recResult = await session.result;
    if (appState.recordingSession === session) {
      appState.recordingSession = null;
    }

    if (epoch !== appState.sessionEpoch || recResult.reason === "cancelled") {
      return;
    }

    if (!recResult.ok) {
      if (recResult.reason === "silence") {
        appState.lastTranscript = "No speech detected.";
        await handleClarification(
          "No speech detected. Please speak your answer.",
          "silence",
          appState.autoClarifyCount < MAX_AUTO_CLARIFY_RETRIES
        );
        return;
      }
      if (recResult.reason === "permission_denied") {
        setState(STATES.ERROR, {
          errorMessage: recResult.error,
          lastRetryAction: () => startListeningForCurrentField()
        });
        return;
      }
      setState(STATES.ERROR, {
        errorMessage: recResult.error || "Microphone recording failed.",
        lastRetryAction: () => startListeningForCurrentField()
      });
      return;
    }

    await processRecordedAnswer(index, recResult);
  }

  async function processRecordedAnswer(index, recResult) {
    const epoch = appState.sessionEpoch;
    const field = appState.guidedFields[index];
    if (!field || field.sensitive) {
      return;
    }

    setState(STATES.TRANSCRIBING, {
      lastTranscript: "",
      errorMessage: ""
    });

    const sttResp = await sendRuntimeMessage("FORMSAATHI_TRANSCRIBE", {
      audioBase64: recResult.audioBase64,
      mimeType: recResult.mimeType,
      language_code: appState.language,
      keyterms: buildKeytermsForField(field),
      is_sensitive: false
    });

    if (epoch !== appState.sessionEpoch) {
      return;
    }

    if (!sttResp.ok) {
      setState(STATES.ERROR, {
        errorMessage: sttResp.error || "Speech transcription failed.",
        lastRetryAction: () => startListeningForCurrentField()
      });
      return;
    }

    const transcript = String(sttResp.transcript || "").trim();
    appState.lastTranscript = transcript;

    if (!transcript) {
      appState.lastTranscript = "No clear words recognized.";
      await handleClarification(
        "No clear words were recognized. Please repeat your answer.",
        "unclear",
        appState.autoClarifyCount < MAX_AUTO_CLARIFY_RETRIES
      );
      return;
    }
    addHistoryEntry("user", transcript);

    setState(STATES.EXTRACTING);

    const extractResp = await sendRuntimeMessage("FORMSAATHI_EXTRACT", {
      transcript,
      language_code: appState.language,
      field: serializeFieldForBackend(field)
    });

    if (epoch !== appState.sessionEpoch) {
      return;
    }

    if (!extractResp.ok) {
      setState(STATES.ERROR, {
        errorMessage: extractResp.error || "Failed to extract field value.",
        lastRetryAction: () => startListeningForCurrentField()
      });
      return;
    }

    const extracted = extractResp.result || {};
    if (extracted.status !== "success") {
      await handleClarification(
        extracted.reason || "Could not extract a valid answer. Please repeat.",
        "unclear",
        appState.autoClarifyCount < MAX_AUTO_CLARIFY_RETRIES
      );
      return;
    }

    setState(STATES.FILLING);

    const fillResult = window.FormSaathiFiller
      ? window.FormSaathiFiller.fillField(field, extracted.value, extracted.display_value)
      : { ok: false, error: "Form filler module is unavailable." };

    if (!fillResult.ok) {
      await handleClarification(
        fillResult.error || "Value failed form validation. Please repeat.",
        "unclear",
        false
      );
      return;
    }

    recordFilledField(index, field, fillResult.displayValue);
    await speakConfirmationAndAdvance(index, field, fillResult.displayValue);
  }

  function recordFilledField(index, field, displayValue) {
    appState.lastFilledValue = String(displayValue ?? "");
    appState.lastFilledLabel = field.label;
    appState.autoClarifyCount = 0;
    appState.filledSummary[index] = {
      label: field.label,
      fieldId: field.fieldId || null,
      type: field.type,
      sensitive: false,
      filled: true,
      manualHandled: false,
      displayValue: String(displayValue ?? "")
    };
    addHistoryEntry(
      "status",
      `${field.label} filled successfully — ${String(displayValue ?? "")}.`
    );
  }

  async function handleClarification(reason, reasonType, autoRelisten) {
    const index = appState.currentIndex;
    const field = appState.guidedFields[index];
    if (!field || field.sensitive) {
      return;
    }

    if (autoRelisten) {
      appState.autoClarifyCount += 1;
    }

    setState(STATES.CLARIFICATION_REQUIRED, {
      clarificationReason:
        !autoRelisten && appState.autoClarifyCount >= MAX_AUTO_CLARIFY_RETRIES
          ? "I'm having trouble understanding your answer. You can retry or enter it manually."
          : reason,
      lastRetryAction: () => startListeningForCurrentField()
    });

    speakPrompt(
      {
        speech_type: "clarification",
        reason_type: reasonType,
        field_id: field.fieldId || "",
        field_label: field.label,
        previous_question: appState.lastQuestionText,
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (appState.currentIndex === index && appState.state === STATES.CLARIFICATION_REQUIRED) {
            appState.currentSpokenText = text;
            addHistoryEntry("assistant", text);
            renderWidget();
          }
        },
        onEnded: () => {
          if (
            appState.state === STATES.CLARIFICATION_REQUIRED &&
            autoRelisten
          ) {
            scheduleListeningAfterSpeech(index);
          }
        },
        onError: (message) => {
          appState.errorMessage = message;
          renderWidget();
        }
      }
    );
  }

  async function speakConfirmationAndAdvance(index, field, displayValue) {
    const nextIndex = index + 1;
    const hasNext = !appState.reviewEditMode && nextIndex < appState.guidedFields.length;
    const nextField = hasNext ? appState.guidedFields[nextIndex] : null;
    const nextIsSensitive = Boolean(nextField && nextField.sensitive);
    const nextIsCompleted = appState.reviewEditMode || !hasNext;

    if (nextField && !nextIsSensitive) {
      appState.currentIndex = nextIndex;
      appState.lastTranscript = "";
      appState.clarificationReason = "";
      appState.autoClarifyCount = 0;
      highlightField(nextField.element, false);
    } else if (nextIsCompleted) {
      clearFieldHighlight();
    }

    setState(STATES.SPEAKING, {
      currentSpokenText: "",
      errorMessage: "",
      lastRetryAction: () => presentFieldAtIndex(nextField ? nextIndex : index)
    });

    speakPrompt(
      {
        speech_type: "confirmation",
        language_code: appState.language,
        confirmed_field_id: field.fieldId || "",
        confirmed_label: field.label,
        confirmed_value: String(displayValue ?? ""),
        next_field_id: nextField && !nextIsSensitive ? nextField.fieldId || "" : "",
        next_field_label: nextField && !nextIsSensitive ? nextField.label : "",
        next_is_sensitive: nextIsSensitive,
        next_is_completed: nextIsCompleted
      },
      {
        onReadyText: (text) => {
          if (appState.state === STATES.SPEAKING) {
            appState.currentSpokenText = text;
            addHistoryEntry("assistant", text);
            renderWidget();
          }
        },
        onEnded: () => {
          if (appState.state !== STATES.SPEAKING) {
            return;
          }
          if (nextIsCompleted) {
            enterCompletedReview(false);
            return;
          }
          if (nextIsSensitive) {
            presentFieldAtIndex(nextIndex);
            return;
          }
          scheduleListeningAfterSpeech(nextIndex);
        },
        onError: (message) => {
          setState(STATES.ERROR, {
            errorMessage: `The field was filled, but its confirmation could not be played. ${message}`,
            lastRetryAction: () => speakConfirmationAndAdvance(index, field, displayValue)
          });
        }
      }
    );
  }

  function enterSensitiveManualEntry(index) {
    // Strictly stop any active recording and release microphone tracks
    stopAllAsyncOperations();

    const field = appState.guidedFields[index];
    appState.currentIndex = index;
    appState.sensitiveMicListening = false;
    highlightField(field.element, true);

    setState(STATES.SENSITIVE_MANUAL_ENTRY, {
      currentSpokenText: "",
      errorMessage: "",
      lastRetryAction: () => enterSensitiveManualEntry(index)
    });

    addSensitiveHistoryEntry("Sensitive field detected — manual entry required.");
    speakPrompt(
      {
        speech_type: "manual_entry",
        language_code: appState.language
      },
      {
        onReadyText: (text) => {
          if (appState.state === STATES.SENSITIVE_MANUAL_ENTRY) {
            appState.currentSpokenText = text;
            renderWidget();
          }
        },
        onEnded: () => {
          // Never auto-start mic on sensitive fields; wait for user action
        },
        onError: (msg) => {
          appState.errorMessage = msg;
          renderWidget();
        }
      }
    );
  }

  function continueAfterSensitiveField() {
    const index = appState.currentIndex;
    const field = appState.guidedFields[index];
    if (field && field.sensitive) {
      // Never read or store sensitive field values!
      addSensitiveHistoryEntry("Sensitive field manually handled.");
      appState.filledSummary[index] = {
        label: field.label,
        fieldId: null,
        type: field.type,
        sensitive: true,
        filled: true,
        manualHandled: true,
        displayValue: ""
      };
    }

    stopAllAsyncOperations();
    if (appState.reviewEditMode) {
      enterCompletedReview(true);
    } else {
      presentFieldAtIndex(index + 1);
    }
  }

  async function listenForSensitiveCompletionPhrase() {
    if (
      appState.state !== STATES.SENSITIVE_MANUAL_ENTRY ||
      appState.sensitiveMicListening ||
      !window.FormSaathiRecorder
    ) {
      return;
    }

    // Stop warning TTS first so assistant never transcribes itself
    stopCurrentAudio();
    cancelRecording();
    const epoch = appState.sessionEpoch;

    appState.sensitiveMicListening = true;
    appState.sensitiveRecordingActive = false;
    appState.errorMessage = "";
    renderWidget();

    const session = window.FormSaathiRecorder.startRecording({
      maxDurationMs: 6000,
      silenceDurationMs: 1200,
      noSpeechTimeoutMs: 5000,
      onLevel: updateMicMeter,
      onRecordingStarted: () => {
        appState.sensitiveRecordingActive = true;
        renderWidget();
      }
    });
    appState.recordingSession = session;

    const recResult = await session.result;
    if (appState.recordingSession === session) {
      appState.recordingSession = null;
    }
    appState.sensitiveMicListening = false;
    appState.sensitiveRecordingActive = false;

    if (epoch !== appState.sessionEpoch || recResult.reason === "cancelled") {
      return;
    }

    if (!recResult.ok) {
      appState.errorMessage =
        "Could not hear confirmation phrase. Click Continue once you have filled the field.";
      renderWidget();
      return;
    }

    const sttResp = await sendRuntimeMessage("FORMSAATHI_TRANSCRIBE", {
      audioBase64: recResult.audioBase64,
      mimeType: recResult.mimeType,
      language_code: appState.language,
      is_sensitive: false
    });

    if (epoch !== appState.sessionEpoch) {
      return;
    }

    if (!sttResp.ok || !sttResp.transcript) {
      appState.errorMessage =
        "Did not catch the completion phrase. Click Continue when ready.";
      renderWidget();
      return;
    }

    const checkResp = await sendRuntimeMessage("FORMSAATHI_CHECK_COMPLETION", {
      transcript: sttResp.transcript,
      language_code: appState.language
    });

    if (epoch !== appState.sessionEpoch) {
      return;
    }

    if (checkResp.ok && checkResp.completed) {
      continueAfterSensitiveField();
      return;
    }

    appState.errorMessage =
      'Please say "I have filled it" / "मी भरले आहे" or click Continue.';
    renderWidget();
  }

  function enterCompletedReview(speakAnnouncement) {
    stopAllAsyncOperations();
    clearFieldHighlight();
    appState.reviewEditMode = false;
    setState(STATES.COMPLETED, {
      currentIndex: -1,
      currentSpokenText: "",
      errorMessage: "",
      manualFallbackActive: false
    });

    if (speakAnnouncement) {
      speakPrompt(
        {
          speech_type: "review",
          language_code: appState.language
        },
        {
          onReadyText: (text) => {
            if (appState.state === STATES.COMPLETED) {
              appState.currentSpokenText = text;
              addHistoryEntry("assistant", text);
              renderWidget();
            }
          },
          onEnded: () => {},
          onError: (message) => {
            appState.errorMessage = message;
            renderWidget();
          }
        }
      );
    }
  }

  function pauseConversation() {
    stopAllAsyncOperations();
    setState(STATES.PAUSED, {
      errorMessage: ""
    });
  }

  function resumeConversation() {
    if (appState.currentIndex < 0 || appState.currentIndex >= appState.guidedFields.length) {
      startConversation();
      return;
    }
    presentFieldAtIndex(appState.currentIndex);
  }

  function openManualFallback() {
    const field = appState.guidedFields[appState.currentIndex];
    if (!field) {
      return;
    }
    if (field.sensitive) {
      enterSensitiveManualEntry(appState.currentIndex);
      return;
    }
    stopAllAsyncOperations();
    highlightField(field.element, false);
    setState(STATES.PAUSED, {
      manualFallbackActive: true,
      errorMessage: ""
    });
  }

  function submitManualFallbackValue(rawValue) {
    const index = appState.currentIndex;
    const field = appState.guidedFields[index];
    if (!field || field.sensitive) {
      return;
    }

    let valueToFill = rawValue;
    let displayVal = rawValue;

    if (field.type === "dropdown" || field.type === "radio") {
      const matchedOpt = (field.options || []).find((o) => o.value === rawValue);
      displayVal = matchedOpt ? matchedOpt.text : rawValue;
    } else if (field.type === "checkbox") {
      valueToFill = Boolean(rawValue);
      displayVal = valueToFill ? "Yes" : "No";
    }

    const fillResult = window.FormSaathiFiller
      ? window.FormSaathiFiller.fillField(field, valueToFill, displayVal)
      : { ok: false, error: "Form filler unavailable." };

    if (!fillResult.ok) {
      appState.errorMessage = fillResult.error || "Invalid value.";
      renderWidget();
      return;
    }

    appState.manualFallbackActive = false;
    recordFilledField(index, field, fillResult.displayValue);
    speakConfirmationAndAdvance(index, field, fillResult.displayValue);
  }

  function cancelToReadyState() {
    stopAllAsyncOperations();
    clearFieldHighlight();
    setState(STATES.IDLE, {
      currentIndex: -1,
      currentSpokenText: "",
      lastTranscript: "",
      lastFilledValue: "",
      clarificationReason: "",
      errorMessage: "",
      manualFallbackActive: false,
      reviewEditMode: false,
      lastRetryAction: null
    });
  }

  function dismissWidget() {
    stopAllAsyncOperations();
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
        width: min(384px, calc(100vw - 24px));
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

      .fs-brand-text { min-width: 0; }
      .fs-title { font-size: 15px; font-weight: 700; line-height: 1.2; }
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
      }

      .fs-icon-btn:hover { background: rgba(255, 255, 255, 0.26); }

      .fs-body {
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 11px;
        overflow-y: auto;
      }

      .fs-pill-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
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

      .fs-pill-teal { background: #f0fdfa; color: #0f766e; border: 1px solid #99f6e4; }
      .fs-pill-emerald { background: #ecfdf5; color: #047857; border: 1px solid #6ee7b7; }
      .fs-pill-amber { background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }
      .fs-pill-green { background: #ecfdf5; color: #15803d; border: 1px solid #bbf7d0; }
      .fs-pill-red { background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
      .fs-pill-slate { background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; }

      .fs-mic-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #ef4444;
        animation: fsPulse 1s infinite ease-in-out;
      }

      @keyframes fsPulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.4; transform: scale(0.82); }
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

      .fs-select, .fs-input {
        width: 100%;
        padding: 8px 10px;
        font-size: 13px;
        font-weight: 500;
        color: #0f172a;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
      }

      .fs-lang-row .fs-select {
        flex: 1;
        max-width: 195px;
        cursor: pointer;
      }

      .fs-select:focus, .fs-input:focus {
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

      .fs-prompt-box.amber { background: #fffbeb; border-color: #fde68a; }
      .fs-prompt-box.red { background: #fef2f2; border-color: #fecaca; }
      .fs-prompt-box.green { background: #ecfdf5; border-color: #bbf7d0; }
      .fs-prompt-box.slate { background: #f8fafc; border-color: #cbd5e1; }

      .fs-field-name {
        font-size: 12px;
        font-weight: 700;
        color: #0f766e;
        margin-bottom: 5px;
      }

      .fs-prompt-box.amber .fs-field-name { color: #b45309; }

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

      .fs-transcript-box {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        padding: 8px 10px;
        font-size: 12px;
        color: #334155;
      }

      .fs-history {
        border-top: 1px solid #e2e8f0;
        padding-top: 8px;
      }

      .fs-history-toggle {
        width: 100%;
        border: 0;
        background: transparent;
        color: #475569;
        font-size: 12px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        padding: 4px 0;
      }

      .fs-history-list {
        display: flex;
        flex-direction: column;
        gap: 7px;
        max-height: 150px;
        overflow-y: auto;
        padding: 8px 2px 2px;
      }

      .fs-history-message {
        width: fit-content;
        max-width: 92%;
        padding: 7px 9px;
        border-radius: 10px;
        font-size: 12px;
        line-height: 1.4;
        overflow-wrap: anywhere;
      }

      .fs-history-assistant {
        align-self: flex-start;
        background: #f1f5f9;
        color: #334155;
      }

      .fs-history-user {
        align-self: flex-end;
        background: #f0fdfa;
        color: #0f766e;
      }

      .fs-history-status {
        align-self: center;
        background: #ecfdf5;
        color: #15803d;
        font-size: 11px;
        font-weight: 700;
      }

      .fs-history-sensitive {
        align-self: flex-start;
        background: #fffbeb;
        color: #92400e;
      }

      .fs-spinner {
        display: inline-block;
        width: 12px;
        height: 12px;
        margin-right: 6px;
        vertical-align: -2px;
        border: 2px solid #99f6e4;
        border-top-color: #0f766e;
        border-radius: 50%;
        animation: fsSpin 0.8s linear infinite;
      }

      @keyframes fsSpin {
        to { transform: rotate(360deg); }
      }

      .fs-filled-chip {
        background: #ecfdf5;
        border: 1px solid #bbf7d0;
        color: #15803d;
        border-radius: 10px;
        padding: 8px 10px;
        font-size: 12px;
        font-weight: 600;
      }

      .fs-mic-meter {
        margin-top: 8px;
        width: 100%;
        height: 6px;
        background: #d1fae5;
        border-radius: 999px;
        overflow: hidden;
      }

      .fs-mic-meter-fill {
        height: 100%;
        width: 8%;
        background: #059669;
        border-radius: 999px;
        transition: width 0.08s linear;
      }

      .fs-inline-error {
        font-size: 12px;
        color: #b91c1c;
        background: #fef2f2;
        border: 1px solid #fecaca;
        border-radius: 8px;
        padding: 8px 10px;
      }

      .fs-manual-box {
        display: flex;
        flex-direction: column;
        gap: 8px;
        background: #f8fafc;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
        padding: 10px;
      }

      .fs-review-list {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 210px;
        overflow-y: auto;
      }

      .fs-review-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        font-size: 12px;
      }

      .fs-review-info { min-width: 0; flex: 1; }
      .fs-review-label { font-weight: 700; color: #0f172a; }
      .fs-review-val {
        color: #0f766e;
        font-weight: 600;
        word-break: break-word;
      }
      .fs-review-val.sensitive { color: #b45309; }

      .fs-review-edit {
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #334155;
        font-size: 11px;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 6px;
        cursor: pointer;
        flex-shrink: 0;
      }

      .fs-review-edit:hover { background: #f1f5f9; }

      .fs-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }

      .fs-btn {
        flex: 1;
        min-width: 92px;
        padding: 8px 11px;
        font-size: 13px;
        font-weight: 600;
        border-radius: 10px;
        cursor: pointer;
        border: 1px solid transparent;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }

      .fs-btn-primary { background: #0f766e; color: #ffffff; }
      .fs-btn-primary:hover { background: #115e59; }
      .fs-btn-danger { background: #dc2626; color: #ffffff; }
      .fs-btn-danger:hover { background: #b91c1c; }
      .fs-btn-secondary {
        background: #ffffff;
        color: #334155;
        border-color: #cbd5e1;
      }
      .fs-btn-secondary:hover { background: #f8fafc; }

      .fs-btn-compact {
        flex: 0 0 auto;
        min-width: auto;
        padding: 8px 10px;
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

      .fs-min-text { font-size: 13px; font-weight: 700; color: #0f172a; }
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

    const header = createEl("header", "fs-header");
    const brand = createEl("div", "fs-brand");
    brand.appendChild(createEl("div", "fs-logo", "FS"));

    const brandText = createEl("div", "fs-brand-text");
    brandText.appendChild(createEl("div", "fs-title", "FormSaathi"));
    brandText.appendChild(createEl("div", "fs-subtitle", "Two-Way Voice Form Assistant"));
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

    const body = createEl("div", "fs-body");
    const badgeInfo = STATE_BADGES[appState.state] || STATE_BADGES.IDLE;

    const pillRow = createEl("div", "fs-pill-row");
    const pill = createEl("span", `fs-pill fs-pill-${badgeInfo.tone}`);
    if (appState.recordingActive || appState.sensitiveRecordingActive) {
      pill.appendChild(createEl("span", "fs-mic-dot"));
    }
    pill.appendChild(
      document.createTextNode(
        appState.sensitiveMicListening && !appState.sensitiveRecordingActive
          ? "Starting microphone..."
          : appState.sensitiveRecordingActive
            ? "Listening for 'Done'"
            : appState.state === STATES.LISTENING && !appState.recordingActive
              ? "Starting microphone..."
              : appState.speechDetected
                ? "Voice detected..."
                : appState.state === STATES.SPEAKING && !appState.audioPlaying
                  ? "Preparing speech..."
                  : appState.audioPlaying
                    ? `🔊 ${badgeInfo.label}`
                    : badgeInfo.label
      )
    );
    pillRow.appendChild(pill);

    if (
      appState.state !== STATES.IDLE &&
      appState.state !== STATES.COMPLETED &&
      appState.guidedFields.length > 0 &&
      appState.currentIndex >= 0
    ) {
      pillRow.appendChild(
        createEl(
          "span",
          "fs-progress",
          `Field ${appState.currentIndex + 1} of ${appState.guidedFields.length}`
        )
      );
    }
    body.appendChild(pillRow);

    renderStateBody(body);
    renderConversationHistory(body);
    card.appendChild(body);
    shadowRoot.appendChild(card);
  }

  function renderFormSummaryBox(body) {
    const counts = getFieldCounts(appState.guidedFields);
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
        `${counts.total} fields detected • ${counts.voiceGuided} voice-filled • ${counts.sensitive} manual-only`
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

    [
      ["mr-IN", "Marathi (मराठी)"],
      ["hi-IN", "Hindi (हिन्दी)"],
      ["en-IN", "English"]
    ].forEach(([val, txt]) => {
      const opt = createEl("option", null, txt);
      opt.value = val;
      select.appendChild(opt);
    });

    select.value = appState.language;

    select.addEventListener("change", (event) => {
      const nextLang = event.target.value;
      if (!SUPPORTED_LANGUAGES.has(nextLang)) {
        return;
      }
      saveStoredLanguage(nextLang);
      appState.language = nextLang;
      renderWidget();
    });

    langRow.appendChild(label);
    langRow.appendChild(select);
    body.appendChild(langRow);
  }

  function renderManualFallbackBox(body, field) {
    const box = createEl("div", "fs-manual-box");
    box.appendChild(
      createEl("div", "fs-field-name", `Manual Entry: ${field.label}`)
    );

    let inputEl;
    if (
      (field.type === "dropdown" || field.type === "radio") &&
      Array.isArray(field.options) &&
      field.options.length > 0
    ) {
      inputEl = createEl("select", "fs-select");
      field.options.forEach((opt) => {
        const o = createEl("option", null, opt.text || opt.value);
        o.value = opt.value;
        inputEl.appendChild(o);
      });
    } else if (field.type === "checkbox") {
      inputEl = createEl("select", "fs-select");
      [
        ["true", "Yes (Checked)"],
        ["false", "No (Unchecked)"]
      ].forEach(([v, t]) => {
        const o = createEl("option", null, t);
        o.value = v;
        inputEl.appendChild(o);
      });
    } else {
      inputEl = createEl("input", "fs-input");
      inputEl.type = field.type === "number" ? "number" : field.type === "date" ? "date" : "text";
      inputEl.placeholder = `Enter ${field.label}`;
      if (field.element && field.element.value) {
        inputEl.value = field.element.value;
      }
    }

    const actions = createEl("div", "fs-actions");
    const saveBtn = createEl("button", "fs-btn fs-btn-primary", "Save & Next");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      const val =
        field.type === "checkbox" ? inputEl.value === "true" : inputEl.value;
      submitManualFallbackValue(val);
    });

    const backVoiceBtn = createEl(
      "button",
      "fs-btn fs-btn-secondary fs-btn-compact",
      "🎤 Use Voice"
    );
    backVoiceBtn.type = "button";
    backVoiceBtn.addEventListener("click", () => {
      appState.manualFallbackActive = false;
      presentFieldAtIndex(appState.currentIndex);
    });

    box.appendChild(inputEl);
    actions.appendChild(saveBtn);
    actions.appendChild(backVoiceBtn);
    box.appendChild(actions);
    body.appendChild(box);
  }

  function renderFieldContextCard(body, helperText, variant) {
    const field = appState.guidedFields[appState.currentIndex];
    const promptBox = createEl("div", `fs-prompt-box${variant ? ` ${variant}` : ""}`);
    promptBox.appendChild(
      createEl(
        "div",
        "fs-field-name",
        field ? `Field: ${field.label}` : "Current Field"
      )
    );
    promptBox.appendChild(
      createEl(
        "div",
        "fs-prompt-text",
        appState.currentSpokenText || "Preparing prompt..."
      )
    );
    if (helperText) {
      promptBox.appendChild(createEl("div", "fs-helper-text", helperText));
    }

    if (
      appState.state === STATES.LISTENING &&
      appState.recordingActive &&
      appState.speechDetectionAvailable
    ) {
      const meter = createEl("div", "fs-mic-meter");
      const fill = createEl("div", "fs-mic-meter-fill");
      fill.id = "fs-mic-meter-fill";
      meter.appendChild(fill);
      promptBox.appendChild(meter);
    }

    body.appendChild(promptBox);

    if (appState.lastFilledValue) {
      body.appendChild(
        createEl(
          "div",
          "fs-filled-chip",
          `${appState.lastFilledLabel || "Field"} filled successfully. Value: ${appState.lastFilledValue}`
        )
      );
    }

    if (appState.lastTranscript) {
      body.appendChild(
        createEl("div", "fs-transcript-box", `What I heard: "${appState.lastTranscript}"`)
      );
    }
  }

  function renderConversationHistory(body) {
    const history = createEl("section", "fs-history");
    const toggle = createEl(
      "button",
      "fs-history-toggle",
      `Conversation history ${appState.historyExpanded ? "⌄" : "⌃"}`
    );
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", String(appState.historyExpanded));
    toggle.addEventListener("click", () => {
      appState.historyExpanded = !appState.historyExpanded;
      renderWidget();
    });
    history.appendChild(toggle);

    if (appState.historyExpanded) {
      const list = createEl("div", "fs-history-list");
      list.setAttribute("aria-label", "Conversation history");
      appState.conversationHistory.forEach((entry) => {
        list.appendChild(
          createEl("div", `fs-history-message fs-history-${entry.role}`, entry.text)
        );
      });
      history.appendChild(list);
      requestAnimationFrame(() => {
        list.scrollTop = list.scrollHeight;
      });
    }

    body.appendChild(history);
  }

  function renderStateBody(body) {
    const field = appState.guidedFields[appState.currentIndex];

    switch (appState.state) {
      case STATES.IDLE: {
        renderFormSummaryBox(body);
        renderLanguageSelector(body);

        const actions = createEl("div", "fs-actions");
        const startBtn = createEl("button", "fs-btn fs-btn-primary", "Start");
        startBtn.type = "button";
        startBtn.disabled = appState.startingConversation;
        if (appState.startingConversation) {
          startBtn.textContent = "Requesting microphone...";
        }
        startBtn.addEventListener("click", startConversation);

        const introBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "🔊 Intro"
        );
        introBtn.type = "button";
        introBtn.addEventListener("click", playFormIntroduction);

        const dismissBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Dismiss"
        );
        dismissBtn.type = "button";
        dismissBtn.addEventListener("click", dismissWidget);

        actions.appendChild(startBtn);
        actions.appendChild(introBtn);
        actions.appendChild(dismissBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.SPEAKING: {
        const isIntro = appState.currentIndex < 0;
        if (isIntro) {
          renderFormSummaryBox(body);
          const promptBox = createEl("div", "fs-prompt-box");
          promptBox.appendChild(
            createEl(
              "div",
              "fs-prompt-text",
              appState.currentSpokenText || "Loading introduction..."
            )
          );
          promptBox.appendChild(
            createEl("div", "fs-helper-text", "Speaking introduction via Bulbul v3...")
          );
          body.appendChild(promptBox);

          const actions = createEl("div", "fs-actions");
          const startNowBtn = createEl("button", "fs-btn fs-btn-primary", "Start");
          startNowBtn.type = "button";
          startNowBtn.addEventListener("click", startConversation);
          const cancelBtn = createEl("button", "fs-btn fs-btn-secondary", "Stop");
          cancelBtn.type = "button";
          cancelBtn.addEventListener("click", cancelToReadyState);
          actions.appendChild(startNowBtn);
          actions.appendChild(cancelBtn);
          body.appendChild(actions);
          break;
        }

        renderFieldContextCard(
          body,
          appState.audioPlaying
            ? "🔊 Speaking... Microphone starts automatically after speech ends."
            : "Preparing speech..."
        );

        const actions = createEl("div", "fs-actions");
        const pauseBtn = createEl("button", "fs-btn fs-btn-secondary", "Stop / Pause");
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", pauseConversation);

        const replayBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "🔊 Replay"
        );
        replayBtn.type = "button";
        replayBtn.addEventListener("click", () => presentFieldAtIndex(appState.currentIndex));

        actions.appendChild(replayBtn);
        actions.appendChild(pauseBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.LISTENING: {
        renderFieldContextCard(
          body,
          appState.speechDetected
            ? "Voice detected..."
            : !appState.recordingActive
              ? "Starting microphone..."
              : appState.speechDetectionAvailable
                ? "Listening... Please speak your answer."
                : "Microphone active. Speak, then press Stop Listening."
        );

        const actions = createEl("div", "fs-actions");
        const stopMicBtn = createEl(
          "button",
          "fs-btn fs-btn-danger",
          "⏹ Stop Listening"
        );
        stopMicBtn.type = "button";
        stopMicBtn.addEventListener("click", () => {
          if (appState.recordingSession) {
            appState.recordingSession.stop();
          }
        });

        const manualBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "✍️ Manual"
        );
        manualBtn.type = "button";
        manualBtn.addEventListener("click", openManualFallback);

        const pauseBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Pause"
        );
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", pauseConversation);

        actions.appendChild(stopMicBtn);
        actions.appendChild(manualBtn);
        actions.appendChild(pauseBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.TRANSCRIBING:
      case STATES.EXTRACTING:
      case STATES.FILLING: {
        const helper =
          appState.state === STATES.TRANSCRIBING
            ? "Understanding your answer..."
            : appState.state === STATES.EXTRACTING
              ? "Extracting field value..."
              : "Filling form field...";
        renderFieldContextCard(body, helper);
        const spinner = createEl("div", "fs-helper-text");
        spinner.appendChild(createEl("span", "fs-spinner"));
        spinner.appendChild(document.createTextNode("Please wait..."));
        body.appendChild(spinner);

        const actions = createEl("div", "fs-actions");
        const pauseBtn = createEl("button", "fs-btn fs-btn-secondary", "Stop / Pause");
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", pauseConversation);
        actions.appendChild(pauseBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.CLARIFICATION_REQUIRED: {
        renderFieldContextCard(
          body,
          "Please clarify or try speaking your answer again.",
          "amber"
        );

        if (appState.lastQuestionText) {
          const previousQuestion = createEl("div", "fs-transcript-box");
          previousQuestion.appendChild(createEl("strong", null, "Previous question: "));
          previousQuestion.appendChild(document.createTextNode(appState.lastQuestionText));
          body.appendChild(previousQuestion);
        }

        if (appState.clarificationReason) {
          body.appendChild(createEl("div", "fs-inline-error", appState.clarificationReason));
        }
        if (appState.errorMessage) {
          body.appendChild(createEl("div", "fs-inline-error", appState.errorMessage));
        }

        const actions = createEl("div", "fs-actions");
        const retryBtn = createEl("button", "fs-btn fs-btn-primary", "🎤 Retry Answer");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", () => startListeningForCurrentField());

        const replayBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "🔊 Replay"
        );
        replayBtn.type = "button";
        replayBtn.addEventListener("click", () => presentFieldAtIndex(appState.currentIndex));

        const manualBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "✍️ Manual"
        );
        manualBtn.type = "button";
        manualBtn.addEventListener("click", openManualFallback);

        const pauseBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Pause"
        );
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", pauseConversation);

        actions.appendChild(retryBtn);
        actions.appendChild(replayBtn);
        actions.appendChild(manualBtn);
        actions.appendChild(pauseBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.SENSITIVE_MANUAL_ENTRY: {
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
              "This field contains sensitive information. Please enter it manually."
          )
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            "Microphone is OFF. FormSaathi never reads, transcribes, or stores sensitive values. Fill the highlighted input on the page, then click Continue."
          )
        );

        if (appState.sensitiveMicListening) {
          const meter = createEl("div", "fs-mic-meter");
          const fill = createEl("div", "fs-mic-meter-fill");
          fill.id = "fs-mic-meter-fill";
          meter.appendChild(fill);
          promptBox.appendChild(meter);
        }
        body.appendChild(promptBox);

        if (appState.errorMessage) {
          body.appendChild(createEl("div", "fs-inline-error", appState.errorMessage));
        }

        const actions = createEl("div", "fs-actions");
        const continueBtn = createEl("button", "fs-btn fs-btn-primary", "Continue");
        continueBtn.type = "button";
        continueBtn.addEventListener("click", continueAfterSensitiveField);

        const doneVoiceBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          appState.sensitiveMicListening
            ? appState.sensitiveRecordingActive
              ? "Listening..."
              : "Starting microphone..."
            : '🎤 Say "Done"'
        );
        doneVoiceBtn.type = "button";
        doneVoiceBtn.disabled = appState.sensitiveMicListening;
        doneVoiceBtn.addEventListener("click", listenForSensitiveCompletionPhrase);

        const pauseBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Pause"
        );
        pauseBtn.type = "button";
        pauseBtn.addEventListener("click", pauseConversation);

        actions.appendChild(continueBtn);
        actions.appendChild(doneVoiceBtn);
        actions.appendChild(pauseBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.PAUSED: {
        if (appState.manualFallbackActive && field && !field.sensitive) {
          renderManualFallbackBox(body, field);
        } else {
          const promptBox = createEl("div", "fs-prompt-box slate");
          promptBox.appendChild(
            createEl(
              "div",
              "fs-field-name",
              field ? `Paused on: ${field.label}` : "Assistant Paused"
            )
          );
          promptBox.appendChild(
            createEl(
              "div",
              "fs-prompt-text",
              "Voice conversation is paused. Microphone is released."
            )
          );
          body.appendChild(promptBox);
        }

        if (appState.errorMessage) {
          body.appendChild(createEl("div", "fs-inline-error", appState.errorMessage));
        }

        const actions = createEl("div", "fs-actions");
        const resumeBtn = createEl("button", "fs-btn fs-btn-primary", "▶ Resume");
        resumeBtn.type = "button";
        resumeBtn.addEventListener("click", resumeConversation);

        if (field && !field.sensitive && !appState.manualFallbackActive) {
          const manualBtn = createEl(
            "button",
            "fs-btn fs-btn-secondary fs-btn-compact",
            "✍️ Manual Entry"
          );
          manualBtn.type = "button";
          manualBtn.addEventListener("click", openManualFallback);
          actions.appendChild(manualBtn);
        }

        const resetBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Reset"
        );
        resetBtn.type = "button";
        resetBtn.addEventListener("click", cancelToReadyState);

        actions.appendChild(resumeBtn);
        actions.appendChild(resetBtn);
        body.appendChild(actions);
        break;
      }

      case STATES.COMPLETED: {
        const promptBox = createEl("div", "fs-prompt-box green");
        promptBox.appendChild(
          createEl("div", "fs-prompt-text", "Form Ready for Review")
        );
        promptBox.appendChild(
          createEl(
            "div",
            "fs-helper-text",
            "Please review all values below and on the page, then click the form's Submit button yourself."
          )
        );
        body.appendChild(promptBox);

        if (appState.errorMessage) {
          body.appendChild(createEl("div", "fs-inline-error", appState.errorMessage));
        }

        const reviewList = createEl("ul", "fs-review-list");
        appState.filledSummary.forEach((entry, idx) => {
          const li = createEl("li", "fs-review-item");
          const info = createEl("div", "fs-review-info");
          info.appendChild(createEl("div", "fs-review-label", entry.label));

          if (entry.sensitive) {
            info.appendChild(
              createEl("div", "fs-review-val sensitive", "Manually handled 🔒")
            );
          } else {
            info.appendChild(
              createEl(
                "div",
                "fs-review-val",
                entry.filled ? entry.displayValue : "Not filled yet"
              )
            );
          }

          li.appendChild(info);

          if (!entry.sensitive) {
            const editBtn = createEl("button", "fs-review-edit", "Re-ask");
            editBtn.type = "button";
            editBtn.addEventListener("click", () => {
              appState.reviewEditMode = true;
              presentFieldAtIndex(idx);
            });
            li.appendChild(editBtn);
          }
          reviewList.appendChild(li);
        });
        body.appendChild(reviewList);

        const actions = createEl("div", "fs-actions");
        const restartBtn = createEl("button", "fs-btn fs-btn-primary", "Start Over");
        restartBtn.type = "button";
        restartBtn.addEventListener("click", startConversation);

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

        if (field && !field.sensitive) {
          const manualBtn = createEl(
            "button",
            "fs-btn fs-btn-secondary fs-btn-compact",
            "✍️ Manual Entry"
          );
          manualBtn.type = "button";
          manualBtn.addEventListener("click", openManualFallback);
          actions.appendChild(manualBtn);
        }

        const backBtn = createEl(
          "button",
          "fs-btn fs-btn-secondary fs-btn-compact",
          "Back"
        );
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
    appState.state = STATES.IDLE;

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

  function getPublicStatus() {
    const field = appState.guidedFields[appState.currentIndex] || null;
    return {
      state: appState.state,
      badgeLabel: (STATE_BADGES[appState.state] || STATE_BADGES.IDLE).label,
      language: appState.language,
      fieldLabel: field ? field.label : "",
      isSensitive: Boolean(field && field.sensitive),
      currentIndex: appState.currentIndex,
      totalFields: appState.guidedFields.length,
      lastFilledValue: appState.lastFilledValue,
      lastTranscript: appState.lastTranscript,
      clarificationReason: appState.clarificationReason,
      errorMessage: appState.errorMessage,
      hasForm: appState.guidedFields.length > 0
    };
  }

  function setupPopupBridge() {
    try {
      if (!chrome.runtime || !chrome.runtime.onMessage) {
        return;
      }
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || !message.type) {
          return false;
        }

        if (message.type === "FORMSAATHI_GET_STATUS") {
          sendResponse({ ok: true, status: getPublicStatus() });
          return false;
        }

        if (message.type === "FORMSAATHI_CONTROL") {
          const action = message.action;
          if (action === "start") {
            startConversation();
          } else if (action === "pause") {
            pauseConversation();
          } else if (action === "resume") {
            resumeConversation();
          } else if (action === "replay" && appState.currentIndex >= 0) {
            presentFieldAtIndex(appState.currentIndex);
          } else if (action === "retry") {
            if (typeof appState.lastRetryAction === "function") {
              appState.lastRetryAction();
            } else {
              startListeningForCurrentField();
            }
          } else if (action === "continue") {
            continueAfterSensitiveField();
          } else if (action === "manual") {
            openManualFallback();
          } else if (action === "stop_listening" && appState.recordingSession) {
            appState.recordingSession.stop();
          }
          sendResponse({ ok: true, status: getPublicStatus() });
          return false;
        }

        return false;
      });
    } catch (_) {
      // Ignore bridge errors
    }
  }

  setupStorageSync();
  setupPopupBridge();
  evaluatePageForForms();
  observeDynamicForms();
})();
