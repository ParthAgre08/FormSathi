import base64
import os
from pathlib import Path

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, request
from flask_cors import CORS

# Load environment variables from backend/.env if present
load_dotenv(dotenv_path=Path(__file__).with_name(".env"))

app = Flask(__name__)
CORS(app)

SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech"
SARVAM_MODEL = "bulbul:v3"
SARVAM_SPEAKER = "shubh"
SARVAM_CODEC = "wav"

SUPPORTED_LANGUAGES = {
    "mr-IN": "Marathi",
    "hi-IN": "Hindi",
}

# Predefined questions in native Devanagari script (no dynamic/invented prompts)
FIELD_QUESTIONS = {
    "full_name": {
        "mr-IN": "तुमचे पूर्ण नाव काय आहे?",
        "hi-IN": "आपका पूरा नाम क्या है?",
    },
    "district": {
        "mr-IN": "तुम्ही कोणत्या जिल्ह्यात राहता?",
        "hi-IN": "आप किस जिले में रहते हैं?",
    },
    "age": {
        "mr-IN": "तुमचे वय किती आहे?",
        "hi-IN": "आपकी उम्र क्या है?",
    },
    "annual_income": {
        "mr-IN": "तुमच्या कुटुंबाचे वार्षिक उत्पन्न किती आहे?",
        "hi-IN": "आपकी वार्षिक आय कितनी है?",
    },
    "education_level": {
        "mr-IN": "तुमची शैक्षणिक पात्रता काय आहे?",
        "hi-IN": "आपकी शैक्षणिक योग्यता क्या है?",
    },
}


@app.get("/health")
def health_check():
    """Return service status and supported configuration without exposing secrets."""
    api_key_set = bool(os.getenv("SARVAM_API_KEY", "").strip())
    return jsonify(
        {
            "status": "ok",
            "service": "formsaathi-tts-backend",
            "api_key_configured": api_key_set,
            "supported_languages": list(SUPPORTED_LANGUAGES.keys()),
            "supported_fields": list(FIELD_QUESTIONS.keys()),
        }
    ), 200


@app.post("/speak")
def speak_field_question():
    """Generate and return WAV speech audio for a supported field and language."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400

    field_id = str(data.get("field_id", "")).strip().lower()
    language_code = str(data.get("language_code", "")).strip()

    if not language_code or language_code not in SUPPORTED_LANGUAGES:
        return jsonify(
            {
                "error": "Unsupported language code. Supported languages: mr-IN, hi-IN."
            }
        ), 400

    if not field_id or field_id not in FIELD_QUESTIONS:
        return jsonify(
            {
                "error": "Unsupported field. No predefined voice question is available for this field."
            }
        ), 400

    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        return jsonify(
            {
                "error": "SARVAM_API_KEY is not configured on the backend. Add it to backend/.env."
            }
        ), 500

    question_text = FIELD_QUESTIONS[field_id][language_code]

    payload = {
        "text": question_text,
        "language_code": language_code,
        "model": SARVAM_MODEL,
        "speaker": SARVAM_SPEAKER,
        "output_audio_codec": SARVAM_CODEC,
    }
    headers = {
        "api-subscription-key": api_key,
        "Content-Type": "application/json",
    }

    try:
        sarvam_response = requests.post(
            SARVAM_TTS_URL,
            json=payload,
            headers=headers,
            timeout=20,
        )
    except requests.exceptions.Timeout:
        return jsonify({"error": "Sarvam TTS request timed out. Please try again."}), 504
    except requests.exceptions.RequestException as exc:
        return jsonify({"error": f"Failed to reach Sarvam TTS API: {exc}"}), 502

    if not sarvam_response.ok:
        detail = ""
        try:
            err_json = sarvam_response.json()
            detail = err_json.get("error", {}).get("message") or err_json.get("detail") or err_json.get("message") or ""
        except ValueError:
            detail = sarvam_response.text[:200]

        message = f"Sarvam TTS API returned status {sarvam_response.status_code}."
        if detail:
            message = f"{message} {detail}"
        return jsonify({"error": message}), 502

    try:
        result_json = sarvam_response.json()
    except ValueError:
        return jsonify({"error": "Invalid JSON response from Sarvam TTS API."}), 502

    audios = result_json.get("audios")
    if not isinstance(audios, list) or not audios or not isinstance(audios[0], str):
        return jsonify({"error": "Sarvam TTS API did not return any audio data."}), 502

    try:
        audio_bytes = base64.b64decode(audios[0], validate=True)
    except Exception:
        return jsonify({"error": "Failed to decode audio returned by Sarvam TTS API."}), 502

    return Response(
        audio_bytes,
        status=200,
        mimetype="audio/wav",
        headers={"Cache-Control": "no-store"},
    )


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
