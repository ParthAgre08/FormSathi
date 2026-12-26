(() => {
  if (window.FormSaathiRecorder) {
    return;
  }

  let activeSession = null;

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

  function pickSupportedMimeType() {
    if (typeof MediaRecorder === "undefined") {
      return "";
    }
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/ogg"
    ];
    for (const mime of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(mime)) {
          return mime;
        }
      } catch (_) {
        // Ignore unsupported check
      }
    }
    return "";
  }

  function mapMediaError(err) {
    const name = (err && err.name) || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return {
        code: "PERMISSION_DENIED",
        message:
          "Microphone permission was denied. Allow microphone access for this site in Chrome settings, or use Manual Entry."
      };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return {
        code: "NO_MICROPHONE",
        message: "No microphone was found on this device. You can use Manual Entry instead."
      };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return {
        code: "MIC_IN_USE",
        message: "Microphone is busy in another application. Close other mic apps or retry."
      };
    }
    if (name === "SecurityError") {
      return {
        code: "BLOCKED_BY_POLICY",
        message:
          "This page restricts microphone access (Permissions-Policy or insecure context). Use Manual Entry or test on localhost/HTTPS."
      };
    }
    return {
      code: "MIC_ERROR",
      message: (err && err.message) || "Unable to access the microphone."
    };
  }

  function stopTracks(stream) {
    if (!stream) {
      return;
    }
    try {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {
          // Ignore track stop failures
        }
      });
    } catch (_) {
      // Ignore stream errors
    }
  }

  /**
   * Request microphone permission inside an explicit user click, then release
   * tracks immediately so TTS playback never overlaps with recording.
   */
  async function requestMicrophonePermission() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        ok: false,
        code: "UNSUPPORTED",
        error: "Microphone recording is not supported in this browser context."
      };
    }

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      return { ok: true };
    } catch (err) {
      const mapped = mapMediaError(err);
      return { ok: false, code: mapped.code, error: mapped.message };
    } finally {
      stopTracks(stream);
    }
  }

  function cancelActiveRecording() {
    if (activeSession) {
      activeSession.cancel();
      activeSession = null;
    }
  }

  function isRecording() {
    return Boolean(activeSession && !activeSession.finished);
  }

  /**
   * Start capturing microphone audio with RMS silence detection and max duration.
   * Returns a session object: { stop(), cancel(), result: Promise<RecordingResult> }.
   */
  function startRecording(options = {}) {
    cancelActiveRecording();

    const maxDurationMs = options.maxDurationMs || 15000;
    const silenceDurationMs = options.silenceDurationMs || 1600;
    const noSpeechTimeoutMs = options.noSpeechTimeoutMs || 7000;
    const speechThreshold = options.speechThreshold || 0.015;
    const onLevel = typeof options.onLevel === "function" ? options.onLevel : null;
    const onRecordingStarted =
      typeof options.onRecordingStarted === "function" ? options.onRecordingStarted : null;
    const onSpeechDetected =
      typeof options.onSpeechDetected === "function" ? options.onSpeechDetected : null;
    const onDetectionUnavailable =
      typeof options.onDetectionUnavailable === "function"
        ? options.onDetectionUnavailable
        : null;

    let stream = null;
    let audioContext = null;
    let mediaRecorder = null;
    let vadInterval = null;
    let maxTimer = null;
    let resolveResult = null;

    const session = {
      finished: false,
      cancelled: false,
      stopReason: "manual",
      stop() {
        if (this.finished) {
          return;
        }
        this.stopReason = "manual";
        finalizeStop();
      },
      cancel() {
        if (this.finished) {
          return;
        }
        this.cancelled = true;
        this.stopReason = "cancelled";
        cleanup();
        finishWith({
          ok: false,
          reason: "cancelled",
          error: "Recording cancelled."
        });
      },
      result: null
    };

    activeSession = session;

    function finishWith(payload) {
      if (session.finished) {
        return;
      }
      session.finished = true;
      if (activeSession === session) {
        activeSession = null;
      }
      if (resolveResult) {
        resolveResult(payload);
      }
    }

    function cleanup() {
      if (vadInterval) {
        clearInterval(vadInterval);
        vadInterval = null;
      }
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
      if (mediaRecorder && mediaRecorder.state !== "inactive") {
        try {
          mediaRecorder.stop();
        } catch (_) {
          // Ignore stop errors
        }
      }
      stopTracks(stream);
      stream = null;

      if (audioContext) {
        try {
          audioContext.close();
        } catch (_) {
          // Ignore AudioContext close errors
        }
        audioContext = null;
      }
    }

    function finalizeStop() {
      if (vadInterval) {
        clearInterval(vadInterval);
        vadInterval = null;
      }
      if (maxTimer) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
      if (mediaRecorder && mediaRecorder.state === "recording") {
        try {
          mediaRecorder.stop();
        } catch (_) {
          cleanup();
          finishWith({
            ok: false,
            reason: "error",
            error: "Failed to stop microphone recording."
          });
        }
      } else {
        cleanup();
      }
    }

    session.result = new Promise(async (resolve) => {
      resolveResult = resolve;

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        finishWith({
          ok: false,
          reason: "unsupported",
          error: "Microphone recording is not supported in this browser context."
        });
        return;
      }

      if (typeof MediaRecorder === "undefined") {
        finishWith({
          ok: false,
          reason: "unsupported",
          error: "MediaRecorder API is unavailable in this browser."
        });
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      } catch (err) {
        const mapped = mapMediaError(err);
        finishWith({
          ok: false,
          reason: mapped.code === "PERMISSION_DENIED" ? "permission_denied" : "mic_error",
          error: mapped.message
        });
        return;
      }

      if (session.cancelled) {
        stopTracks(stream);
        stream = null;
        return;
      }

      const chunks = [];
      const mimeType = pickSupportedMimeType();
      const startedAt = performance.now();
      let hadSpeech = false;
      let vadAvailable = false;
      let lastSpeechAt = startedAt;

      try {
        mediaRecorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
      } catch (_) {
        cleanup();
        finishWith({
          ok: false,
          reason: "mic_error",
          error: "Unable to initialize audio recorder."
        });
        return;
      }

      mediaRecorder.addEventListener("dataavailable", (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      });

      mediaRecorder.addEventListener("error", () => {
        cleanup();
        finishWith({
          ok: false,
          reason: "mic_error",
          error: "An error occurred while recording audio."
        });
      });

      mediaRecorder.addEventListener("stop", async () => {
        const durationMs = Math.round(performance.now() - startedAt);
        const stopReason = session.stopReason;
        const recordedMime = mediaRecorder.mimeType || mimeType || "audio/webm";
        cleanup();

        if (session.cancelled) {
          finishWith({ ok: false, reason: "cancelled", error: "Recording cancelled." });
          return;
        }

        if (stopReason === "no_speech") {
          finishWith({
            ok: false,
            reason: "silence",
            durationMs,
            hadSpeech: false,
            error: "No speech detected. Please try speaking again."
          });
          return;
        }

        const blob = new Blob(chunks, { type: recordedMime });
        if (!blob || blob.size < 200) {
          finishWith({
            ok: false,
            reason: "silence",
            durationMs,
            hadSpeech,
            error: "Recorded audio was empty. Please try speaking again."
          });
          return;
        }

        try {
          const buffer = await blob.arrayBuffer();
          const audioBase64 = arrayBufferToBase64(buffer);
          finishWith({
            ok: true,
            reason: stopReason,
            audioBase64,
            mimeType: recordedMime,
            durationMs,
            hadSpeech
          });
        } catch (_) {
          finishWith({
            ok: false,
            reason: "encode_error",
            error: "Failed to process recorded audio."
          });
        }
      });

      // Setup Web Audio RMS silence detector (never connected to speaker output)
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          audioContext = new AudioCtx();
          if (audioContext.state === "suspended") {
            await audioContext.resume();
          }
          if (audioContext.state !== "running") {
            throw new Error("AudioContext did not enter the running state.");
          }
          const source = audioContext.createMediaStreamSource(stream);
          const analyser = audioContext.createAnalyser();
          analyser.fftSize = 1024;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.fftSize);
          vadAvailable = true;

          vadInterval = setInterval(() => {
            if (session.finished || session.cancelled) {
              return;
            }
            analyser.getByteTimeDomainData(dataArray);
            let sumSq = 0;
            for (let i = 0; i < dataArray.length; i += 1) {
              const centered = (dataArray[i] - 128) / 128;
              sumSq += centered * centered;
            }
            const rms = Math.sqrt(sumSq / dataArray.length);
            if (onLevel) {
              onLevel(Math.min(1, rms * 6));
            }

            const now = performance.now();
            if (rms >= speechThreshold) {
              if (!hadSpeech && onSpeechDetected) {
                onSpeechDetected();
              }
              hadSpeech = true;
              lastSpeechAt = now;
            } else if (hadSpeech && now - lastSpeechAt >= silenceDurationMs) {
              session.stopReason = "silence_after_speech";
              finalizeStop();
            } else if (!hadSpeech && now - startedAt >= noSpeechTimeoutMs) {
              session.stopReason = "no_speech";
              finalizeStop();
            }
          }, 80);
        } else if (onDetectionUnavailable) {
          onDetectionUnavailable();
        }
      } catch (err) {
        if (audioContext) {
          try {
            audioContext.close();
          } catch (_) {
            // Ignore AudioContext close errors
          }
          audioContext = null;
        }
        if (onDetectionUnavailable) {
          onDetectionUnavailable(err);
        }
      }

      if (session.cancelled || session.finished) {
        cleanup();
        finishWith({ ok: false, reason: "cancelled", error: "Recording cancelled." });
        return;
      }

      maxTimer = setTimeout(() => {
        if (!session.finished && !session.cancelled) {
          session.stopReason = hadSpeech || !vadAvailable ? "max_duration" : "no_speech";
          finalizeStop();
        }
      }, maxDurationMs);

      try {
        mediaRecorder.start(250);
        if (onRecordingStarted) {
          onRecordingStarted();
        }
      } catch (_) {
        cleanup();
        finishWith({
          ok: false,
          reason: "mic_error",
          error: "Failed to start audio recording."
        });
      }
    });

    return session;
  }

  window.FormSaathiRecorder = {
    requestMicrophonePermission,
    startRecording,
    cancelActiveRecording,
    isRecording
  };
})();
