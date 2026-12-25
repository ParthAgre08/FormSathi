# FormSaathi

**FormSaathi** is a multilingual voice-based form-filling assistant built to help citizens who struggle with complex online government and scholarship forms.

In the current milestone, FormSaathi scans any webpage form, identifies fillable fields while keeping sensitive inputs manual-only, and speaks field questions aloud in **Marathi** or **Hindi** using the **Sarvam AI Bulbul v3** Text-to-Speech API via a local Python Flask backend.

---

## Features Implemented

- **Webpage Form Detection (Chrome Extension MV3):**
  - Scans visible and enabled `input`, `select`, and `textarea` elements using `chrome.scripting.executeScript`.
  - Extracts labels from `<label>`, ARIA attributes, `placeholder`, `name`, or `id`.
  - Identifies field types (`text`, `number`, `dropdown`, `textarea`, etc.) without reading or transmitting any entered field values.
  - Flags sensitive fields (**Aadhaar**, **PAN**, **OTP**, **password**, **bank/card details**) for manual entry only.
- **Multilingual Voice Questions (Sarvam AI Bulbul v3 TTS):**
  - Language selector in the extension popup supporting **Marathi (`mr-IN`)** and **Hindi (`hi-IN`)**.
  - Speaker button (`🔊 Ask`) beside each non-sensitive detected field.
  - Sensitive fields never display a speaker button and remain manual-entry only.
  - Predefined Devanagari questions mapped on the backend for:
    - `full_name` (Full Name)
    - `district` (District)
    - `age` (Age)
    - `annual_income` (Annual Income)
    - `education_level` (Education Level)
  - Unrecognized fields show an unsupported-field notice instead of inventing questions.
  - Automatically stops any previous audio before playing a new question.
- **Secure Local Flask Backend:**
  - Keeps `SARVAM_API_KEY` on the server in `backend/.env` (never exposed in the extension).
  - Provides `GET /health` and `POST /speak` endpoints returning playable `audio/wav` audio.
- **Demo Scholarship Form:**
  - Clean local scholarship application form in `demo-form/index.html` for end-to-end testing.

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
     python -m venv venv
     .\venv\Scripts\Activate.ps1
     ```
   - **macOS / Linux:**
     ```bash
     python3 -m venv venv
     source venv/bin/activate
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
6. *(If updating from Day 1, click the **Reload** icon on the FormSaathi card in `chrome://extensions/`.)*

---

## Testing Steps

1. **Start the Flask backend** (`python app.py` inside `backend/`) and confirm `http://127.0.0.1:5000/health` returns `"status": "ok"` and `"api_key_configured": true`.
2. **Open the Demo Form** using VS Code **Live Server** (`demo-form/index.html` → right-click → **Open with Live Server**, e.g. `http://127.0.0.1:5500/demo-form/index.html`).
3. **Scan the form:**
   - Click the **FormSaathi** extension icon.
   - Click **Scan Form**.
   - Confirm **6** fields are detected (`Full Name`, `District`, `Age`, `Annual Income (INR)`, `Education Level`, and `Aadhaar Number`).
   - Confirm **Aadhaar Number** shows `🔒 Manual entry` and has **no speaker button**.
4. **Test Marathi & Hindi TTS:**
   - Select **Marathi (मराठी)** in **Voice Language** and click `🔊 Ask` beside **Full Name** (`तुमचे पूर्ण नाव काय आहे?` plays).
   - Switch to **Hindi (हिन्दी)** and click `🔊 Ask` beside **District** (`आप किस जिले में रहते हैं?` plays, and any previous audio stops immediately).
5. **Test Error Handling:**
   - Stop the Flask backend and click `🔊 Ask` → confirm a clear backend connection error banner appears.
   - Scan a restricted Chrome page (such as `chrome://extensions/`) → confirm an unsupported-page message appears.
