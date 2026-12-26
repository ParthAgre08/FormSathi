# FormSaathi

**FormSaathi** is a two-way multilingual voice-based conversational form-filling assistant built for the **Sarvam AI Year-End Hackathon**. It helps citizens complete online government and scholarship forms in **Marathi (`mr-IN`)**, **Hindi (`hi-IN`)**, and **English (`en-IN`)** using **Sarvam AI Bulbul v3** (Text-to-Speech) and **Sarvam AI Saaras v4** (Speech-to-Text), while keeping sensitive fields strictly manual-only.

---

## Features Implemented

- **Automatic Form Detection (`extension/form-detector.js`):**
  - Automatically scans webpages at `document_idle` and watches dynamically loaded forms with a debounced `MutationObserver`.
  - Detects visible, enabled `input`, `select`, and `textarea` fields (including grouped radio buttons, checkboxes, date inputs, numbers, and dropdowns), ignoring hidden/button/search inputs.
  - Extracts metadata (`label`, `type`, `required`, `min`/`max`, selectable `options`) without reading sensitive values.
- **Two-Way Conversational Flow & State Machine (`extension/content.js`):**
  - States: `IDLE`, `SPEAKING`, `LISTENING`, `TRANSCRIBING`, `EXTRACTING`, `FILLING`, `CLARIFICATION_REQUIRED`, `SENSITIVE_MANUAL_ENTRY`, `PAUSED`, `COMPLETED`, `ERROR`.
  - **Speak -> Listen -> Transcribe -> Extract -> Fill -> Confirm & Advance** loop with zero overlap between TTS playback and microphone recording.
  - Speaks confirmation of each filled value and introduces the next field in one natural utterance.
  - Re-asks/clarifies when an answer is unclear, silent, or fails validation — never advances automatically on invalid input. Automatic clarification is capped at two attempts.
  - Shows the previous question and what was heard during clarification, and provides a collapsible, in-memory conversation history that omits sensitive-field values.
- **Chrome MV3 Microphone Recording (`extension/voice-recorder.js`):**
  - Requests microphone permission through an explicit user click (**Start**), then releases tracks before TTS plays.
  - Starts recording only after Bulbul v3 playback finishes, reflects actual recorder/speech-detection state in the widget, displays an audio-level bar when Web Audio monitoring is available, stops after 7 seconds without speech or 1.6 seconds of silence, and caps recording at 15 seconds. If monitoring is unavailable, it records to the limit or manual stop and still sends audio for transcription.
  - Releases microphone tracks immediately on stop, pause, close, sensitive field, or error.
- **Bounded voice requests:** extension requests time out after 35 seconds (`extension/background.js`); Sarvam speech API requests use `SARVAM_API_TIMEOUT_SECONDS` (default 25 seconds).
- **Sarvam Saaras STT & Natural-Language Extraction (`backend/app.py`, `backend/extractor.py`):**
  - `POST /transcribe` calls `https://api.sarvam.ai/speech-to-text` (`saaras:v4`, `mode=transcribe`) without persisting audio files.
  - `POST /extract` extracts only the requested field value using deterministic multilingual parsing (English/Hindi/Marathi spoken numbers, Devanagari digits, scales like `lakh`/`लाख`, dropdown/radio option matching, dates, checkboxes, and name/text cleanup), with optional validated Sarvam LLM fallback (`sarvam-105b`) for complex utterances.
- **Automatic DOM Form Filling (`extension/form-filler.js`):**
  - Fills text, number, textarea, select dropdown, radio button, checkbox, and date inputs directly on the webpage.
  - Uses native prototype setters and dispatches `input`, `change`, and `blur` events so React-controlled and standard forms recognize updates.
- **Sensitive Field Protection (`SENSITIVE_MANUAL_ENTRY`):**
  - Detects Aadhaar, PAN, OTP, password, PIN, CVV, bank account, IFSC, passport, and card fields.
  - Immediately stops and releases the microphone, highlights the field in amber, speaks a manual-entry warning, and waits for **Continue** (or an explicit **Say "Done"** completion-phrase check that never reads or logs field values).
- **Final Review & Extension Popup Sync (`extension/popup.html`, `extension/popup.js`):**
  - Displays a summary of filled normal fields (with **Re-ask** buttons) and marks sensitive fields as `Manually handled 🔒` without displaying values. Never auto-submits forms.
  - Preserves the toolbar popup's **Scan Form**, **Voice Language**, and per-field `🔊 Ask` controls while adding synced live assistant status and controls.

---

## Project Structure

```text
FormSathi/
├── .gitignore
├── README.md
├── backend/
│   ├── .env.example
│   ├── .gitignore
│   ├── app.py
│   ├── extractor.py
│   ├── requirements.txt
│   └── test_app.py
├── demo-form/
│   └── index.html
└── extension/
    ├── background.js
    ├── content.js
    ├── form-detector.js
    ├── form-filler.js
    ├── manifest.json
    ├── popup.css
    ├── popup.html
    ├── popup.js
    ├── voice-recorder.js
    └── voice-recorder.test.cjs
```

---

## Environment Configuration

1. Copy `backend/.env.example` to `backend/.env`:
   ```powershell
   Copy-Item backend\.env.example backend\.env
   ```
2. Add your Sarvam AI API key in `backend/.env` (never commit `.env` or expose keys in `extension/`):
   ```env
   SARVAM_API_KEY=your_actual_sarvam_api_key
   ```
3. Optional environment variables (defaults shown):
   - `SARVAM_TTS_MODEL=bulbul:v3`
   - `SARVAM_TTS_SPEAKER=shubh`
   - `SARVAM_STT_MODEL=saaras:v4`
   - `SARVAM_API_TIMEOUT_SECONDS=25`
   - `ENABLE_LLM_EXTRACTION=true`
   - `SARVAM_LLM_MODEL=sarvam-105b`

---

## Running the Backend (Windows PowerShell)

From the repository root (`FormSathi`):

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

If `.venv` is already set up, you can start it directly from the repository root with:

```powershell
.\backend\.venv\Scripts\python.exe .\backend\app.py
```

Verify the server is healthy:

```powershell
Invoke-RestMethod http://127.0.0.1:5000/health
```

---

## Loading & Reloading the Chrome Extension

1. Open Google Chrome and go to `chrome://extensions/`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select `FormSathi\extension` (or click the **Reload** icon on the existing FormSaathi card after updating files).
4. Refresh any open form tab (e.g., `http://127.0.0.1:5500/demo-form/index.html`) so the updated content scripts load.

---

## Automated Unit Tests (Mocked APIs)

Run the Python backend/extractor and mocked microphone-recorder tests:

```powershell
.\backend\.venv\Scripts\python.exe -m unittest discover -s backend -v
node --test extension\voice-recorder.test.cjs
```

These tests mock Sarvam and browser media APIs; they do not verify a live microphone, Chrome extension session, or Sarvam API.

---

## Live End-to-End Testing Checklist (Demo Scholarship Form)

1. Start Flask (`.\backend\.venv\Scripts\python.exe .\backend\app.py`) and confirm `api_key_configured` is `true` at `http://127.0.0.1:5000/health`.
2. Serve `demo-form/index.html` over `http://127.0.0.1:5500/demo-form/index.html` (e.g. VS Code Live Server).
3. Confirm the floating **FormSaathi** widget appears at bottom-right showing **6 fields detected**.
4. Select **Marathi**, **Hindi**, or **English**, and click **Start**. Allow Chrome microphone permission when prompted.
5. Verify each field flow:
   - **Full Name**: Speak `"माझं पूर्ण नाव राहुल पाटील आहे."` / `"My name is Rahul Patil"` -> fills **Full Name**, speaks confirmation + asks **District**.
   - **District**: Speak `"मी पुणे जिल्ह्यात राहतो"` / `"I live in Pune district"` -> selects **Pune**, speaks confirmation + asks **Age**.
   - **Age**: Speak `"माझं वय एकोणीस वर्षे आहे"` / `"I am nineteen years old"` -> fills **19** (also test out-of-range `"5"` to verify clarification).
   - **Annual Income (INR)**: Speak `"My annual income is two lakh rupees"` / `"दोन लाख रुपये"` -> fills **200000**.
   - **Education Level**: Speak `"I am currently studying in third year"` -> selects **Undergraduate**.
   - **Aadhaar Number (Sensitive)**: Confirm microphone turns OFF, field highlights in amber, manual-entry warning plays, and assistant waits until you fill it manually and click **Continue** (or click **Say "Done"** and speak `"मी भरले आहे"` / `"I have filled it"`).
6. Confirm the **Form Ready for Review** summary lists normal values, marks Aadhaar as `Manually handled 🔒`, allows **Re-ask** on normal fields, and never submits the form automatically.
7. Open the toolbar popup and verify **Scan Form**, per-field `🔊 Ask`, and synced live assistant status still work.
