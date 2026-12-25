const BACKEND_BASE_URL = "http://127.0.0.1:5000";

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

function decodeBase64Utf8(b64) {
  if (!b64) {
    return "";
  }
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  } catch (_) {
    return "";
  }
}

async function handleSpeakRequest(payload) {
  try {
    const response = await fetch(`${BACKEND_BASE_URL}/speak`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      let errorMessage = `Voice request failed (HTTP ${response.status}).`;
      try {
        const errData = await response.json();
        if (errData && errData.error) {
          errorMessage = errData.error;
        }
      } catch (_) {
        // Keep default HTTP status message
      }
      return { ok: false, error: errorMessage };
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
  } catch (_) {
    return {
      ok: false,
      error:
        "Could not connect to the FormSaathi backend at http://127.0.0.1:5000. Make sure Flask is running."
    };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "FORMSAATHI_SPEAK") {
    return false;
  }

  handleSpeakRequest(message.payload || {}).then(sendResponse);
  return true;
});
