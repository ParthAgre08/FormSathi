const BACKEND_BASE_URL = "http://127.0.0.1:5000";
const BACKEND_REQUEST_TIMEOUT_MS = 35000;
const activeRequests = new Map();

async function fetchBackend(url, options, requestId) {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, BACKEND_REQUEST_TIMEOUT_MS);
  if (requestId) {
    activeRequests.set(requestId, controller);
  }

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const responseBody = await response.arrayBuffer();
    return new Response(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error("The FormSaathi backend request timed out.");
      timeoutError.name = "TimeoutError";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (requestId && activeRequests.get(requestId) === controller) {
      activeRequests.delete(requestId);
    }
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];

  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...slice));
  }

  return btoa(chunks.join(""));
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64Utf8(b64) {
  if (!b64) {
    return "";
  }
  try {
    const bytes = base64ToUint8Array(b64);
    return new TextDecoder("utf-8").decode(bytes);
  } catch (_) {
    return "";
  }
}

async function parseErrorResponse(response, fallbackMsg) {
  let errorMessage = `${fallbackMsg} (HTTP ${response.status}).`;
  try {
    const errData = await response.json();
    if (errData && errData.error) {
      errorMessage = errData.error;
    }
  } catch (_) {
    // Keep default HTTP status message
  }
  return errorMessage;
}

const BACKEND_OFFLINE_MSG =
  "Could not connect to the FormSaathi backend at http://127.0.0.1:5000. Make sure Flask is running.";
const BACKEND_TIMEOUT_MSG =
  "The FormSaathi backend request timed out. Check that Flask and the Sarvam API are responding, then retry.";

function getBackendRequestError(error) {
  return error && error.name === "TimeoutError" ? BACKEND_TIMEOUT_MSG : BACKEND_OFFLINE_MSG;
}

async function handleSpeakRequest(payload, requestId) {
  try {
    const response = await fetchBackend(`${BACKEND_BASE_URL}/speak`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    }, requestId);

    if (!response.ok) {
      return {
        ok: false,
        error: await parseErrorResponse(response, "Voice request failed")
      };
    }

    const spokenTextHeader = response.headers.get("X-Spoken-Text-B64");
    const spokenText = decodeBase64Utf8(spokenTextHeader);
    const audioBuffer = await response.arrayBuffer();
    const audioBase64 = arrayBufferToBase64(audioBuffer);

    return {
      ok: true,
      audioBase64,
      mimeType: "audio/wav",
      spokenText
    };
  } catch (error) {
    return { ok: false, error: getBackendRequestError(error) };
  }
}

async function handleTranscribeRequest(payload, requestId) {
  try {
    const { audioBase64, mimeType, language_code, keyterms, is_sensitive } = payload || {};
    if (is_sensitive) {
      return { ok: false, error: "Sensitive fields cannot be transcribed." };
    }
    if (!audioBase64) {
      return { ok: false, error: "No recorded audio was provided." };
    }

    const audioBytes = base64ToUint8Array(audioBase64);
    const safeMime = mimeType || "audio/webm";
    const ext = safeMime.includes("wav") ? "wav" : safeMime.includes("ogg") ? "ogg" : "webm";
    const audioBlob = new Blob([audioBytes], { type: safeMime });

    const formData = new FormData();
    formData.append("file", audioBlob, `recording.${ext}`);
    formData.append("language_code", language_code || "mr-IN");
    if (Array.isArray(keyterms) && keyterms.length > 0) {
      formData.append("keyterms", JSON.stringify(keyterms.slice(0, 50)));
    }

    const response = await fetchBackend(`${BACKEND_BASE_URL}/transcribe`, {
      method: "POST",
      body: formData
    }, requestId);

    if (!response.ok) {
      return {
        ok: false,
        error: await parseErrorResponse(response, "Speech transcription failed")
      };
    }

    const data = await response.json();
    return {
      ok: true,
      transcript: data.transcript || "",
      language_code: data.language_code || language_code
    };
  } catch (error) {
    return { ok: false, error: getBackendRequestError(error) };
  }
}

async function handleExtractRequest(payload, requestId) {
  try {
    const response = await fetchBackend(`${BACKEND_BASE_URL}/extract`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload || {})
    }, requestId);

    if (!response.ok) {
      return {
        ok: false,
        error: await parseErrorResponse(response, "Answer extraction failed")
      };
    }

    const result = await response.json();
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: getBackendRequestError(error) };
  }
}

async function handleCheckCompletionRequest(payload, requestId) {
  try {
    const response = await fetchBackend(`${BACKEND_BASE_URL}/check-completion`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload || {})
    }, requestId);

    if (!response.ok) {
      return {
        ok: false,
        error: await parseErrorResponse(response, "Completion check failed")
      };
    }

    const data = await response.json();
    return { ok: true, completed: Boolean(data.completed) };
  } catch (error) {
    return { ok: false, error: getBackendRequestError(error) };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }

  if (message.type === "FORMSAATHI_CANCEL_REQUEST") {
    const controller = activeRequests.get(message.requestId);
    if (controller) {
      controller.abort();
      activeRequests.delete(message.requestId);
    }
    return false;
  }

  if (message.type === "FORMSAATHI_SPEAK") {
    handleSpeakRequest(message.payload || {}, message.requestId).then(sendResponse);
    return true;
  }

  if (message.type === "FORMSAATHI_TRANSCRIBE") {
    handleTranscribeRequest(message.payload || {}, message.requestId).then(sendResponse);
    return true;
  }

  if (message.type === "FORMSAATHI_EXTRACT") {
    handleExtractRequest(message.payload || {}, message.requestId).then(sendResponse);
    return true;
  }

  if (message.type === "FORMSAATHI_CHECK_COMPLETION") {
    handleCheckCompletionRequest(message.payload || {}, message.requestId).then(sendResponse);
    return true;
  }

  return false;
});
