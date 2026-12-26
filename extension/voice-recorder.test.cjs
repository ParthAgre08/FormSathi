const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const recorderSource = fs.readFileSync(
  path.join(__dirname, "voice-recorder.js"),
  "utf8"
);

class FakeMediaRecorder {
  constructor() {
    this.state = "inactive";
    this.mimeType = "audio/webm";
    this.listeners = new Map();
  }

  static isTypeSupported() {
    return false;
  }

  addEventListener(name, listener) {
    this.listeners.set(name, listener);
  }

  start() {
    this.state = "recording";
    this.chunkTimer = setInterval(() => {
      const data = new Blob([Buffer.alloc(256)]);
      this.listeners.get("dataavailable")({ data });
    }, 5);
  }

  stop() {
    if (this.state === "inactive") {
      return;
    }
    this.state = "inactive";
    clearInterval(this.chunkTimer);
    setTimeout(() => {
      this.listeners.get("dataavailable")({ data: new Blob([Buffer.alloc(256)]) });
      this.listeners.get("stop")();
    }, 0);
  }
}

function loadRecorder(getUserMedia) {
  const window = {};
  const context = vm.createContext({
    window,
    navigator: { mediaDevices: { getUserMedia } },
    MediaRecorder: FakeMediaRecorder,
    Blob,
    Uint8Array,
    ArrayBuffer,
    btoa,
    performance,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  });
  vm.runInContext(recorderSource, context);
  return window.FormSaathiRecorder;
}

test("records audio to max duration if Web Audio speech detection is unavailable", async () => {
  const track = { stopped: false, stop() { this.stopped = true; } };
  const recorder = loadRecorder(async () => ({ getTracks: () => [track] }));
  let detectionUnavailable = false;

  const session = recorder.startRecording({
    maxDurationMs: 30,
    onDetectionUnavailable: () => {
      detectionUnavailable = true;
    }
  });
  const result = await session.result;

  assert.equal(detectionUnavailable, true);
  assert.equal(result.ok, true);
  assert.equal(result.reason, "max_duration");
  assert.equal(result.hadSpeech, false);
  assert.ok(result.audioBase64.length > 0);
  assert.equal(track.stopped, true);
});

test("releases a microphone stream if cancellation happens during permission setup", async () => {
  let resolveStream;
  const track = { stopped: false, stop() { this.stopped = true; } };
  const recorder = loadRecorder(
    () => new Promise((resolve) => { resolveStream = resolve; })
  );

  const session = recorder.startRecording();
  session.cancel();
  assert.equal((await session.result).reason, "cancelled");

  resolveStream({ getTracks: () => [track] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(track.stopped, true);
});
