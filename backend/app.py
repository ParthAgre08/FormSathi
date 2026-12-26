import base64
import json
import os
from pathlib import Path

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, request
from flask_cors import CORS

from extractor import extract_field_value, is_completion_phrase

# Load environment variables from backend/.env if present
load_dotenv(dotenv_path=Path(__file__).with_name(".env"))

app = Flask(__name__)
CORS(app, expose_headers=["X-Spoken-Text-B64"])

SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech"
SARVAM_STT_URL = "https://api.sarvam.ai/speech-to-text"
SARVAM_TTS_MODEL = os.getenv("SARVAM_TTS_MODEL", "bulbul:v3").strip() or "bulbul:v3"
SARVAM_STT_MODEL = os.getenv("SARVAM_STT_MODEL", "saaras:v4").strip() or "saaras:v4"
SARVAM_SPEAKER = os.getenv("SARVAM_TTS_SPEAKER", "shubh").strip() or "shubh"
SARVAM_API_TIMEOUT_SECONDS = int(os.getenv("SARVAM_API_TIMEOUT_SECONDS", "25"))
if SARVAM_API_TIMEOUT_SECONDS <= 0:
    raise ValueError("SARVAM_API_TIMEOUT_SECONDS must be a positive integer.")
SARVAM_CODEC = "wav"

SUPPORTED_LANGUAGES = {
    "mr-IN": "Marathi",
    "hi-IN": "Hindi",
    "en-IN": "English",
}

# Predefined questions in native scripts for core fields
FIELD_QUESTIONS = {
    "full_name": {
        "mr-IN": "कृपया तुमचे पूर्ण नाव सांगा.",
        "hi-IN": "आपका पूरा नाम क्या है?",
        "en-IN": "Please tell me your full name.",
    },
    "district": {
        "mr-IN": "तुम्ही कोणत्या जिल्ह्यात राहता?",
        "hi-IN": "आप किस जिले में रहते हैं?",
        "en-IN": "Which district do you live in?",
    },
    "age": {
        "mr-IN": "तुमचे वय किती आहे?",
        "hi-IN": "आपकी उम्र क्या है?",
        "en-IN": "What is your age?",
    },
    "annual_income": {
        "mr-IN": "तुमच्या कुटुंबाचे वार्षिक उत्पन्न किती आहे?",
        "hi-IN": "आपकी वार्षिक आय कितनी है?",
        "en-IN": "What is your annual income?",
    },
    "education_level": {
        "mr-IN": "तुमची शैक्षणिक पात्रता काय आहे?",
        "hi-IN": "आपकी शैक्षणिक योग्यता क्या है?",
        "en-IN": "What is your education level?",
    },
}

# Predefined form introductions (scholarship demo form vs generic fallback)
FORM_INTRODUCTIONS = {
    "scholarship": {
        "mr-IN": "नमस्कार! हा शिष्यवृत्ती अर्ज आहे. तुम्हाला हा अर्ज भरायला माझी मदत हवी आहे का?",
        "hi-IN": "नमस्कार! यह छात्रवृत्ति आवेदन पत्र है। क्या आपको यह फॉर्म भरने में मेरी सहायता चाहिए?",
        "en-IN": "Hello! This is a scholarship application form. Would you like my help filling it out?",
    },
    "generic": {
        "mr-IN": "नमस्कार! या पृष्ठावर एक फॉर्म आढळला आहे. तुम्हाला हा फॉर्म भरायला माझी मदत हवी आहे का?",
        "hi-IN": "नमस्कार! इस पृष्ठ पर एक फॉर्म मिला है। क्या आपको यह फॉर्म भरने में मेरी सहायता चाहिए?",
        "en-IN": "Hello! A form was detected on this page. Would you like my help filling it out?",
    },
}

# Predefined manual-entry instructions for sensitive fields (never mentions or reads field values)
MANUAL_ENTRY_INSTRUCTIONS = {
    "mr-IN": "हा संवेदनशील माहितीचा फील्ड आहे. कृपया ही माहिती स्वतः भरा. भरल्यानंतर Continue वर क्लिक करा किंवा मी भरले आहे असे सांगा.",
    "hi-IN": "यह संवेदनशील जानकारी वाला फ़ील्ड है। सुरक्षा के लिए कृपया इसे स्वयं भरें। भरने के बाद Continue पर क्लिक करें या मैंने भर दिया है कहें।",
    "en-IN": "This field contains sensitive information. For your security, please fill it manually, then click Continue or tap Speak Done.",
}

REVIEW_ANNOUNCEMENTS = {
    "mr-IN": "सर्व फील्ड पूर्ण झाले आहेत. कृपया तुमचा फॉर्म तपासा आणि तयार झाल्यावर स्वतः सबमिट करा.",
    "hi-IN": "सभी फ़ील्ड पूरे हो गए हैं। कृपया अपने फॉर्म की समीक्षा करें और तैयार होने पर स्वयं सबमिट करें।",
    "en-IN": "All fields have been handled. Please review your form and submit it yourself when ready.",
}

GENERIC_CLARIFICATIONS = {
    "mr-IN": "माफ करा, मला ते नीट समजले नाही. कृपया पुन्हा एकदा स्पष्ट सांगा.",
    "hi-IN": "माफ़ कीजिए, मैं स्पष्ट समझ नहीं पाया। कृपया अपना उत्तर फिर से बताएं।",
    "en-IN": "Sorry, I did not catch that clearly. Please repeat your answer.",
}

SILENCE_CLARIFICATIONS = {
    "mr-IN": "कोणताही आवाज ऐकू आला नाही. कृपया पुन्हा बोलून उत्तर द्या.",
    "hi-IN": "कोई आवाज़ सुनाई नहीं दी। कृपया फिर से बोलकर उत्तर दें।",
    "en-IN": "I did not hear anything. Please try speaking your answer again.",
}

SPOKEN_FIELD_LABELS = {
    "full_name": {"mr-IN": "नाव", "hi-IN": "नाम", "en-IN": "Full Name"},
    "district": {"mr-IN": "जिल्हा", "hi-IN": "जिला", "en-IN": "District"},
    "age": {"mr-IN": "वय", "hi-IN": "उम्र", "en-IN": "Age"},
    "annual_income": {"mr-IN": "वार्षिक उत्पन्न", "hi-IN": "वार्षिक आय", "en-IN": "Annual Income"},
    "education_level": {"mr-IN": "शैक्षणिक पात्रता", "hi-IN": "शैक्षणिक योग्यता", "en-IN": "Education Level"},
}

NEXT_FIELD_PROMPTS = {
    "full_name": {
        "mr-IN": "आता तुमचे पूर्ण नाव सांगा.",
        "hi-IN": "अब अपना पूरा नाम बताएं।",
        "en-IN": "Now please tell me your full name.",
    },
    "district": {
        "mr-IN": "आता तुमचा जिल्हा सांगा.",
        "hi-IN": "अब अपना जिला बताएं।",
        "en-IN": "Now which district do you live in?",
    },
    "age": {
        "mr-IN": "आता तुमचे वय सांगा.",
        "hi-IN": "अब अपनी उम्र बताएं।",
        "en-IN": "Now what is your age?",
    },
    "annual_income": {
        "mr-IN": "आता तुमचे वार्षिक उत्पन्न सांगा.",
        "hi-IN": "अब अपनी वार्षिक आय बताएं।",
        "en-IN": "Now what is your annual income?",
    },
    "education_level": {
        "mr-IN": "आता तुमची शैक्षणिक पात्रता सांगा.",
        "hi-IN": "अब अपनी शैक्षणिक योग्यता बताएं।",
        "en-IN": "Now what is your education level?",
    },
}


def _validate_language_code(raw_code):
    language_code = str(raw_code or "").strip()
    if not language_code or language_code not in SUPPORTED_LANGUAGES:
        return None, (
            jsonify(
                {
                    "error": "Unsupported language code. Supported languages: mr-IN, hi-IN, en-IN."
                }
            ),
            400,
        )
    return language_code, None


def _build_field_question(language_code, field_id, field_label, is_next=False):
    fid = str(field_id or "").strip().lower()
    if fid in FIELD_QUESTIONS:
        if is_next and fid in NEXT_FIELD_PROMPTS:
            return NEXT_FIELD_PROMPTS[fid][language_code]
        return FIELD_QUESTIONS[fid][language_code]

    clean_label = str(field_label or "").strip()
    if not clean_label:
        return None

    if language_code == "mr-IN":
        return (
            f"आता {clean_label} सांगा."
            if is_next
            else f"कृपया {clean_label} सांगा."
        )
    if language_code == "hi-IN":
        return (
            f"अब {clean_label} बताएं।"
            if is_next
            else f"कृपया {clean_label} बताएं।"
        )
    return (
        f"Now please provide {clean_label}."
        if is_next
        else f"Please tell me your {clean_label}."
    )


def _build_confirmation_sentence(language_code, field_id, field_label, display_value):
    fid = str(field_id or "").strip().lower()
    spoken_label = (
        SPOKEN_FIELD_LABELS.get(fid, {}).get(language_code)
        or str(field_label or "Field").strip()
    )
    clean_value = str(display_value or "").strip()

    if language_code == "mr-IN":
        return f"तुमचे {spoken_label} {clean_value} असे भरले आहे."
    if language_code == "hi-IN":
        return f"आपका {spoken_label} {clean_value} भर दिया गया है।"
    return f"Filled {spoken_label} as {clean_value}."


def resolve_speech_text(data):
    """Resolve Devanagari or English speech text for fields, intros, confirmations, clarifications, and review."""
    language_code, err = _validate_language_code(data.get("language_code", ""))
    if err is not None:
        return None, None, err

    if data.get("is_sensitive") is True:
        speech_type = str(data.get("speech_type", "")).strip().lower()
        if speech_type not in {"manual_entry", "review"}:
            return None, None, (
                jsonify({"error": "Sensitive field values cannot be spoken."}),
                400,
            )

    speech_type = str(data.get("speech_type", "field")).strip().lower()

    if speech_type == "field":
        field_id = str(data.get("field_id", "")).strip().lower()
        field_label = str(data.get("field_label", "")).strip()
        text = _build_field_question(language_code, field_id, field_label, is_next=False)
        if not text:
            return None, None, (
                jsonify(
                    {
                        "error": "Unsupported field. Provide a supported field_id or field_label."
                    }
                ),
                400,
            )
        return text, language_code, None

    if speech_type == "intro":
        form_type = str(data.get("form_type", "generic")).strip().lower()
        if form_type not in FORM_INTRODUCTIONS:
            form_type = "generic"
        return FORM_INTRODUCTIONS[form_type][language_code], language_code, None

    if speech_type == "manual_entry":
        return MANUAL_ENTRY_INSTRUCTIONS[language_code], language_code, None

    if speech_type == "confirmation":
        confirmed_value = str(data.get("confirmed_value", "")).strip()
        if not confirmed_value:
            return None, None, (
                jsonify({"error": "confirmed_value is required for confirmation speech."}),
                400,
            )
        confirmed_sentence = _build_confirmation_sentence(
            language_code,
            data.get("confirmed_field_id"),
            data.get("confirmed_label"),
            confirmed_value,
        )

        if data.get("next_is_completed"):
            return f"{confirmed_sentence} {REVIEW_ANNOUNCEMENTS[language_code]}", language_code, None

        if data.get("next_is_sensitive"):
            return confirmed_sentence, language_code, None

        next_question = _build_field_question(
            language_code,
            data.get("next_field_id"),
            data.get("next_field_label"),
            is_next=True,
        )
        if next_question:
            return f"{confirmed_sentence} {next_question}", language_code, None
        return confirmed_sentence, language_code, None

    if speech_type == "clarification":
        reason_type = str(data.get("reason_type", "unclear")).strip().lower()
        field_id = str(data.get("field_id", "")).strip().lower()
        previous_question = str(data.get("previous_question", "")).strip()
        if reason_type == "silence":
            if field_id == "full_name":
                name_prompts = {
                    "mr-IN": "कदाचित हा फील्ड तुम्हाला समजला नसेल. मी पुन्हा सांगतो. कृपया तुमचे पूर्ण नाव सांगा, ज्यात तुमचे पहिले आणि आडनाव समाविष्ट असेल.",
                    "hi-IN": "शायद यह फ़ील्ड स्पष्ट नहीं हुआ। कृपया अपना पूरा नाम बताएं, जिसमें आपका पहला और अंतिम नाम शामिल हो।",
                    "en-IN": "I think you may not have understood this field. Please tell me your full name, including your first and last name.",
                }
                return name_prompts[language_code], language_code, None
            if field_id == "age":
                age_prompts = {
                    "mr-IN": "कृपया तुमचे वय वर्षांमध्ये सांगा, उदाहरणार्थ, एकोणीस किंवा वीस.",
                    "hi-IN": "कृपया अपनी उम्र वर्षों में बताएं, जैसे उन्नीस या बीस।",
                    "en-IN": "Please tell me your age in years, for example, nineteen or twenty.",
                }
                return age_prompts[language_code], language_code, None
            if previous_question:
                if language_code == "mr-IN":
                    return (
                        f"कदाचित हा फील्ड तुम्हाला समजला नसेल. मी पुन्हा सांगतो. {previous_question}",
                        language_code,
                        None,
                    )
                if language_code == "hi-IN":
                    return (
                        f"शायद यह फ़ील्ड स्पष्ट नहीं हुआ। मैं इसे फिर से पूछता हूँ। {previous_question}",
                        language_code,
                        None,
                    )
                return (
                    f"I think you may not have understood this field. Let me explain it again. {previous_question}",
                    language_code,
                    None,
                )
            return SILENCE_CLARIFICATIONS[language_code], language_code, None

        if field_id == "age":
            age_clarifications = {
                "mr-IN": "कृपया तुमचे वय वर्षांमध्ये सांगा, उदाहरणार्थ, एकोणीस किंवा वीस.",
                "hi-IN": "कृपया अपनी उम्र वर्षों में बताएं, जैसे उन्नीस या बीस।",
                "en-IN": "Please tell me your age in years, for example, nineteen or twenty.",
            }
            return age_clarifications[language_code], language_code, None

        field_label = str(data.get("field_label", "")).strip()
        base_prompt = GENERIC_CLARIFICATIONS[language_code]
        if previous_question:
            return f"{base_prompt} {previous_question}", language_code, None
        if field_label:
            if language_code == "mr-IN":
                return f"{base_prompt} ({field_label})", language_code, None
            if language_code == "hi-IN":
                return f"{base_prompt} ({field_label})", language_code, None
            return f"I could not verify {field_label}. Please repeat your answer.", language_code, None
        return base_prompt, language_code, None

    if speech_type == "review":
        return REVIEW_ANNOUNCEMENTS[language_code], language_code, None

    return None, None, (
        jsonify(
            {
                "error": "Unsupported speech_type. Supported types: field, intro, manual_entry, confirmation, clarification, review."
            }
        ),
        400,
    )


def _extract_sarvam_error(sarvam_response):
    detail = ""
    try:
        err_json = sarvam_response.json()
        err_obj = err_json.get("error")
        if isinstance(err_obj, dict):
            detail = err_obj.get("message") or ""
        elif isinstance(err_obj, str):
            detail = err_obj
        detail = detail or err_json.get("detail") or err_json.get("message") or ""
    except ValueError:
        detail = sarvam_response.text[:200]
    return detail


@app.get("/health")
def health_check():
    """Return service status and supported configuration without exposing secrets."""
    api_key_set = bool(os.getenv("SARVAM_API_KEY", "").strip())
    return jsonify(
        {
            "status": "ok",
            "service": "formsaathi-voice-backend",
            "api_key_configured": api_key_set,
            "tts_model": SARVAM_TTS_MODEL,
            "stt_model": SARVAM_STT_MODEL,
            "supported_languages": list(SUPPORTED_LANGUAGES.keys()),
            "supported_fields": list(FIELD_QUESTIONS.keys()),
            "supported_speech_types": [
                "field",
                "intro",
                "manual_entry",
                "confirmation",
                "clarification",
                "review",
            ],
            "supported_form_types": list(FORM_INTRODUCTIONS.keys()),
        }
    ), 200


@app.post("/speak")
def speak_field_question():
    """Generate and return WAV speech audio via Sarvam Bulbul v3."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400

    question_text, language_code, err_response = resolve_speech_text(data)
    if err_response is not None:
        return err_response

    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        return jsonify(
            {
                "error": "SARVAM_API_KEY is not configured on the backend. Add it to backend/.env."
            }
        ), 500

    payload = {
        "text": question_text,
        "language_code": language_code,
        "model": SARVAM_TTS_MODEL,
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
            timeout=SARVAM_API_TIMEOUT_SECONDS,
        )
    except requests.exceptions.Timeout:
        return jsonify({"error": "Sarvam TTS request timed out. Please try again."}), 504
    except requests.exceptions.RequestException as exc:
        return jsonify({"error": f"Failed to reach Sarvam TTS API: {exc}"}), 502

    if not sarvam_response.ok:
        detail = _extract_sarvam_error(sarvam_response)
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

    spoken_text_b64 = base64.b64encode(question_text.encode("utf-8")).decode("ascii")

    return Response(
        audio_bytes,
        status=200,
        mimetype="audio/wav",
        headers={
            "Cache-Control": "no-store",
            "X-Spoken-Text-B64": spoken_text_b64,
        },
    )


@app.post("/transcribe")
def transcribe_audio():
    """Transcribe user speech audio via Sarvam Saaras STT without persisting audio."""
    audio_bytes = None
    filename = "recording.webm"
    content_type = "audio/webm"
    raw_language_code = ""
    raw_keyterms = None
    is_sensitive = False

    if request.files and "file" in request.files:
        uploaded = request.files["file"]
        audio_bytes = uploaded.read()
        filename = uploaded.filename or "recording.webm"
        content_type = uploaded.mimetype or "audio/webm"
        raw_language_code = request.form.get("language_code", "")
        raw_keyterms = request.form.get("keyterms")
        is_sensitive = request.form.get("is_sensitive", "").strip().lower() in {"1", "true", "yes"}
    else:
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Provide multipart audio file or JSON audio_base64."}), 400
        audio_b64 = data.get("audio_base64", "")
        if not isinstance(audio_b64, str) or not audio_b64.strip():
            return jsonify({"error": "audio_base64 is required."}), 400
        try:
            audio_bytes = base64.b64decode(audio_b64, validate=True)
        except Exception:
            return jsonify({"error": "Invalid base64 audio payload."}), 400
        content_type = str(data.get("mime_type", "audio/webm")).strip() or "audio/webm"
        ext = "wav" if "wav" in content_type else ("ogg" if "ogg" in content_type else "webm")
        filename = f"recording.{ext}"
        raw_language_code = data.get("language_code", "")
        raw_keyterms = data.get("keyterms")
        is_sensitive = bool(data.get("is_sensitive", False))

    if is_sensitive:
        return jsonify({"error": "Sensitive fields must never be transcribed."}), 400

    if not audio_bytes or len(audio_bytes) < 100:
        return jsonify({"error": "Recorded audio is empty or too short. Please try again."}), 400

    if raw_language_code.strip().lower() == "unknown":
        language_code = "unknown"
    else:
        language_code, err_response = _validate_language_code(raw_language_code)
        if err_response is not None:
            return err_response

    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        return jsonify(
            {
                "error": "SARVAM_API_KEY is not configured on the backend. Add it to backend/.env."
            }
        ), 500

    form_data = {
        "model": SARVAM_STT_MODEL,
        "mode": "transcribe",
        "language_code": language_code,
    }

    # Optional keyterm biasing supported on saaras:v4 (e.g., dropdown option labels)
    if raw_keyterms and SARVAM_STT_MODEL.startswith("saaras:v4"):
        if isinstance(raw_keyterms, list):
            clean_terms = [str(t).strip() for t in raw_keyterms if str(t).strip()][:50]
            if clean_terms:
                form_data["keyterms"] = json.dumps(clean_terms, ensure_ascii=False)
        elif isinstance(raw_keyterms, str) and raw_keyterms.strip():
            form_data["keyterms"] = raw_keyterms.strip()

    headers = {
        "api-subscription-key": api_key,
    }
    files = {
        "file": (filename, audio_bytes, content_type),
    }

    try:
        sarvam_response = requests.post(
            SARVAM_STT_URL,
            headers=headers,
            data=form_data,
            files=files,
            timeout=SARVAM_API_TIMEOUT_SECONDS,
        )
    except requests.exceptions.Timeout:
        return jsonify({"error": "Sarvam STT request timed out. Please try again."}), 504
    except requests.exceptions.RequestException as exc:
        return jsonify({"error": f"Failed to reach Sarvam STT API: {exc}"}), 502

    if not sarvam_response.ok:
        detail = _extract_sarvam_error(sarvam_response)
        message = f"Sarvam STT API returned status {sarvam_response.status_code}."
        if detail:
            message = f"{message} {detail}"
        return jsonify({"error": message}), 502

    try:
        result_json = sarvam_response.json()
    except ValueError:
        return jsonify({"error": "Invalid JSON response from Sarvam STT API."}), 502

    transcript = str(result_json.get("transcript", "")).strip()
    detected_language = result_json.get("language_code") or language_code

    return jsonify(
        {
            "transcript": transcript,
            "language_code": detected_language,
        }
    ), 200


@app.post("/extract")
def extract_answer():
    """Extract and validate only the requested field value from a spoken transcript."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400

    language_code, err_response = _validate_language_code(data.get("language_code", ""))
    if err_response is not None:
        return err_response

    field = data.get("field")
    if not isinstance(field, dict):
        return jsonify({"error": "field metadata object is required."}), 400

    if field.get("sensitive"):
        return jsonify({"error": "Sensitive fields must never be extracted or transmitted."}), 400

    transcript = str(data.get("transcript", "")).strip()
    allow_llm = bool(data.get("allow_llm", True))

    try:
        result = extract_field_value(
            transcript=transcript,
            language_code=language_code,
            field=field,
            allow_llm=allow_llm,
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify(result), 200


@app.post("/check-completion")
def check_completion():
    """
    Verify only whether a user uttered a completion phrase after manually entering
    a sensitive field. Never stores, extracts, or echoes sensitive values.
    """
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400

    _, err_response = _validate_language_code(data.get("language_code", ""))
    if err_response is not None:
        return err_response

    transcript = str(data.get("transcript", "")).strip()
    return jsonify({"completed": is_completion_phrase(transcript)}), 200


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
