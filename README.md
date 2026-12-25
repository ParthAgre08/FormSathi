# FormSaathi

**FormSaathi** is a multilingual voice-based form-filling assistant built to help citizens who struggle with complex online government and scholarship forms.

FormSaathi automatically detects meaningful forms on webpages, displays an isolated floating conversational assistant widget, introduces the form in **Marathi (`mr-IN`)** or **Hindi (`hi-IN`)** via **Sarvam AI Bulbul v3** Text-to-Speech, guides the user sequentially through supported fields with visual field highlighting, and pauses for manual entry on sensitive inputs. The manual extension popup also remains available.

---

## Features Implemented

- **Automatic Form Detection (Content Script):**
  - Runs automatically on webpages (`document_idle`) and watches for dynamically loaded forms using a debounced `MutationObserver`.
  - Reuses the shared detection engine in `extension/form-detector.js` to scan visible, enabled `input`, `select`, and `textarea` elements.
  - Ignores hidden, disabled, button/submit, and search-only inputs so pages without meaningful forms do not show the assistant.
  - Extracts form metadata (heading, title, and field labels) without reading or transmitting any entered field values.
  - Avoids duplicate widgets on the page.
- **Floating Conversational Widget (Shadow DOM):**
  - Positioned at the bottom-right corner with white background, teal primary theme, rounded corners, minimize/expand, and close/dismiss controls.
  - Styled inside an open **Shadow DOM** root so host webpage CSS does not leak into or break the widget.
  - Displays detected form status, extracted form title, language selector (**Marathi** and **Hindi** persisted via `chrome.storage.local`), **Start Assistance**, and **Dismiss** buttons.
  - Closing or dismissing the widget immediately stops any active audio playback and clears field highlights.
- **Predefined Form Introductions & Conversational State Machine:**
  - State machine states: `FORM_DETECTED`, `LANGUAGE_SELECTION`, `INTRODUCTION`, `AWAITING_CONSENT`, `ASKING_QUESTION`, `WAITING_FOR_ANSWER`, `PAUSED`, `COMPLETED`, `ERROR`.
  - Uses a predefined scholarship introduction for the demo scholarship form and a generic introduction when a form's purpose cannot be determined (never inventing purposes).
  - Speaks the introduction via Bulbul v3 after **Start Assistance**, then waits for **Start** / **Cancel** consent.
  - After **Start**, identifies the first supported non-sensitive field, scrolls to and highlights the field on the page, displays the question in the widget, speaks it via Bulbul v3, and provides **Next** / **Replay** buttons for sequential navigation.
- **Sensitive Field Protection (Manual Entry Only):**
  - Detects **Aadhaar**, **PAN**, **OTP**, **password**, and **bank/card details**.
  - Never reads, extracts, or speaks sensitive field values.
  - Transitions to `PAUSED`, highlights the sensitive field, speaks a predefined manual-entry instruction, and waits for **Continue**.
- **Existing Extension Popup Preserved:**
  - Clicking the **FormSaathi** toolbar icon still opens the popup with **Scan Form**, **Voice Language** (synced with `chrome.storage.local`), and per-field `🔊 Ask` buttons.
- **Secure Local Flask Backend:**
  - Keeps `SARVAM_API_KEY` on the server in `backend/.env` (never exposed in the extension).
  - Provides `GET /health` and `POST /speak` (supporting `field`, `intro`, and `manual_entry` predefined prompts, returning playable `audio/wav` audio and `X-Spoken-Text-B64`).
- **Demo Scholarship Form:**
  - Local scholarship application form in `demo-form/index.html` for end-to-end testing.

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
│   └── requirements.txt
├── demo-form/
│   └── index.html
└── extension/
    ├── background.js
    ├── content.js
    ├── form-detector.js
    ├── manifest.json
    ├── popup.css
    ├── popup.html
    └── popup.js
```

---

## Python Environment Setup

1. Open a terminal in the `backend` folder:
   ```bash
   cd backend
   ```
2. Create and activate a Python virtual environment:
   - **Windows (PowerShell):**
     ```powershell
     python -m venv .venv
     .\.venv\Scripts\Activate.ps1
     ```
   - **macOS / Linux:**
     ```bash
     python3 -m venv .venv
     source .venv/bin/activate
     ```
3. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

---

## Sarvam API Key Configuration

1. Copy `backend/.env.example` to `backend/.env`:
   - **Windows (PowerShell):**
     ```powershell
     Copy-Item .env.example .env
     ```
   - **macOS / Linux:**
     ```bash
     cp .env.example .env
     ```
2. Open `backend/.env` and add your Sarvam AI API key:
   ```env
   SARVAM_API_KEY=your_actual_sarvam_api_key
   ```
3. Never commit `.env` to GitHub (already excluded in `.gitignore` and `backend/.gitignore`).

---

## Flask Startup Commands

From the `backend` directory (with your virtual environment activated):

```bash
python app.py
```

The server starts on:
- `http://127.0.0.1:5000`

Verify it is running by visiting `http://127.0.0.1:5000/health` in your browser or running:

```bash
curl http://127.0.0.1:5000/health
```

---

## Chrome Extension Loading Instructions

1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select the `FormSathi/extension` folder.
5. Pin **FormSaathi** from the Chrome Extensions toolbar menu.
6. *(If updating an existing unpacked install, click the **Reload** icon on the FormSaathi card in `chrome://extensions/` and refresh any open tabs.)*

---

## Manual End-to-End Testing Checklist

1. **Start the Flask backend** (`python app.py` inside `backend/`) and confirm `http://127.0.0.1:5000/health` returns `"status": "ok"` and `"api_key_configured": true`.
2. **Verify automatic detection on the Demo Form:**
   - Open `demo-form/index.html` using VS Code **Live Server** (e.g. `http://127.0.0.1:5500/demo-form/index.html`).
   - Confirm the floating **FormSaathi** widget appears automatically at the bottom-right corner showing **Form detected** and **Scholarship Application Form**.
3. **Verify non-form pages stay clean:**
   - Open a page without a form (e.g., an article or search homepage) and confirm the floating widget does **not** appear.
4. **Verify language persistence & introduction audio:**
   - Select **Marathi (मराठी)** or **Hindi (हिन्दी)** in the widget, reload the page, and confirm the selected language is remembered.
   - Click **Start Assistance** and confirm the scholarship introduction speaks in the chosen language (`INTRODUCTION` → `AWAITING_CONSENT`).
5. **Verify sequential questions, field highlighting & sensitive field pause:**
   - Click **Start** to give consent.
   - Confirm **Full Name** is highlighted on the page, its question is displayed in the widget, and spoken audio plays.
   - Click **Next** through **District**, **Age**, **Annual Income (INR)**, and **Education Level**.
   - Confirm reaching **Aadhaar Number** pauses the assistant (`PAUSED`), highlights the field in amber, speaks the manual-entry instruction without reading any value, and shows **Continue**.
   - Click **Continue** to reach **Completed**.
6. **Verify close/minimize & popup compatibility:**
   - Trigger audio playback and click the widget's **×** Close button → confirm audio stops immediately and highlights clear.
   - Click the **FormSaathi** extension icon and click **Scan Form** → confirm the existing popup still scans 6 fields and plays `🔊 Ask` questions.
