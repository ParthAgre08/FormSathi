const BACKEND_BASE_URL = "http://127.0.0.1:5000";
const STORAGE_KEY_LANGUAGE = "formsaathi_language";
const SUPPORTED_LANGUAGES = new Set(["mr-IN", "hi-IN"]);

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

initStoredLanguage();

scanBtn.addEventListener("click", handleScanClick);
languageSelect.addEventListener("change", () => {
  stopCurrentAudio();
  clearTtsStatus();
  saveStoredLanguage(languageSelect.value);
});

async function initStoredLanguage() {
  try {
    if (!chrome.storage || !chrome.storage.local) {
      return;
    }
    const result = await chrome.storage.local.get([STORAGE_KEY_LANGUAGE]);
    const saved = result[STORAGE_KEY_LANGUAGE];
    if (SUPPORTED_LANGUAGES.has(saved)) {
      languageSelect.value = saved;
    }
  } catch (_) {
    // Keep default language selection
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

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["form-detector.js"]
    });

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () =>
        window.FormSaathiDetector
          ? window.FormSaathiDetector.detectFormFields()
          : []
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
