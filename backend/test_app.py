import base64
import io
import os
import unittest
from unittest.mock import MagicMock, patch

import app as backend_app
import extractor
import requests


DEMO_DISTRICT_OPTIONS = [
    {"value": "pune", "text": "Pune"},
    {"value": "mumbai", "text": "Mumbai"},
    {"value": "nagpur", "text": "Nagpur"},
    {"value": "nashik", "text": "Nashik"},
    {"value": "jaipur", "text": "Jaipur"},
    {"value": "lucknow", "text": "Lucknow"},
]

DEMO_EDU_OPTIONS = [
    {"value": "high-school", "text": "High School (Class 10)"},
    {"value": "higher-secondary", "text": "Higher Secondary (Class 12)"},
    {"value": "diploma", "text": "Diploma"},
    {"value": "undergraduate", "text": "Undergraduate"},
    {"value": "postgraduate", "text": "Postgraduate"},
]


class ExtractorTests(unittest.TestCase):
    def test_full_name_multilingual(self):
        field = {"label": "Full Name", "type": "text", "field_id": "full_name", "sensitive": False}

        res_mr = extractor.extract_field_value("माझं पूर्ण नाव राहुल पाटील आहे.", "mr-IN", field, allow_llm=False)
        self.assertEqual(res_mr["status"], "success")
        self.assertEqual(res_mr["value"], "राहुल पाटील")

        res_hi = extractor.extract_field_value("मेरा नाम राहुल पाटिल है", "hi-IN", field, allow_llm=False)
        self.assertEqual(res_hi["status"], "success")
        self.assertEqual(res_hi["value"], "राहुल पाटिल")

        res_en = extractor.extract_field_value("My name is rahul patil", "en-IN", field, allow_llm=False)
        self.assertEqual(res_en["status"], "success")
        self.assertEqual(res_en["value"], "Rahul Patil")

    def test_age_spoken_numbers_and_bounds(self):
        field = {
            "label": "Age",
            "type": "number",
            "field_id": "age",
            "min": "10",
            "max": "40",
            "sensitive": False,
        }

        res_mr = extractor.extract_field_value("माझं वय एकोणीस वर्षे आहे.", "mr-IN", field, allow_llm=False)
        self.assertEqual(res_mr["status"], "success")
        self.assertEqual(res_mr["value"], "19")

        res_hi = extractor.extract_field_value("मेरी उम्र उन्नीस साल है", "hi-IN", field, allow_llm=False)
        self.assertEqual(res_hi["status"], "success")
        self.assertEqual(res_hi["value"], "19")

        res_en = extractor.extract_field_value("I am nineteen years old", "en-IN", field, allow_llm=False)
        self.assertEqual(res_en["status"], "success")
        self.assertEqual(res_en["value"], "19")

        res_oob = extractor.extract_field_value("I am five years old", "en-IN", field, allow_llm=False)
        self.assertEqual(res_oob["status"], "clarification_required")

    def test_annual_income_scales(self):
        field = {"label": "Annual Income (INR)", "type": "number", "field_id": "annual_income", "min": "0", "sensitive": False}

        res_en = extractor.extract_field_value("My annual income is two lakh rupees", "en-IN", field, allow_llm=False)
        self.assertEqual(res_en["status"], "success")
        self.assertEqual(res_en["value"], "200000")

        res_mr = extractor.extract_field_value("माझे वार्षिक उत्पन्न दोन लाख रुपये आहे", "mr-IN", field, allow_llm=False)
        self.assertEqual(res_mr["status"], "success")
        self.assertEqual(res_mr["value"], "200000")

        res_hi = extractor.extract_field_value("मेरी वार्षिक आय डेढ़ लाख रुपये है", "hi-IN", field, allow_llm=False)
        self.assertEqual(res_hi["status"], "success")
        self.assertEqual(res_hi["value"], "150000")

    def test_dropdown_district_and_education(self):
        dist_field = {
            "label": "District",
            "type": "dropdown",
            "field_id": "district",
            "options": DEMO_DISTRICT_OPTIONS,
            "sensitive": False,
        }
        res_en = extractor.extract_field_value("I live in Pune district", "en-IN", dist_field, allow_llm=False)
        self.assertEqual(res_en["status"], "success")
        self.assertEqual(res_en["value"], "pune")
        self.assertEqual(res_en["display_value"], "Pune")

        res_mr = extractor.extract_field_value("मी पुणे जिल्ह्यात राहतो", "mr-IN", dist_field, allow_llm=False)
        self.assertEqual(res_mr["status"], "success")
        self.assertEqual(res_mr["value"], "pune")

        res_bad = extractor.extract_field_value("I live in Atlantis", "en-IN", dist_field, allow_llm=False)
        self.assertEqual(res_bad["status"], "clarification_required")

        edu_field = {
            "label": "Education Level",
            "type": "dropdown",
            "field_id": "education_level",
            "options": DEMO_EDU_OPTIONS,
            "sensitive": False,
        }
        res_edu = extractor.extract_field_value("I am currently studying in third year", "en-IN", edu_field, allow_llm=False)
        self.assertEqual(res_edu["status"], "success")
        self.assertEqual(res_edu["value"], "undergraduate")

        # When a literal "Third Year" option is available, prefer it
        edu_with_third = {
            "label": "Education",
            "type": "dropdown",
            "options": [{"value": "third-year", "text": "Third Year"}, *DEMO_EDU_OPTIONS],
            "sensitive": False,
        }
        res_third = extractor.extract_field_value("I am currently studying in third year", "en-IN", edu_with_third, allow_llm=False)
        self.assertEqual(res_third["status"], "success")
        self.assertEqual(res_third["display_value"], "Third Year")

    def test_checkbox_date_and_uncertain(self):
        cb_field = {"label": "Agree to terms", "type": "checkbox", "sensitive": False}
        self.assertEqual(extractor.extract_field_value("होय", "mr-IN", cb_field, allow_llm=False)["value"], True)
        self.assertEqual(extractor.extract_field_value("No", "en-IN", cb_field, allow_llm=False)["value"], False)

        date_field = {"label": "Date of Birth", "type": "date", "sensitive": False}
        self.assertEqual(
            extractor.extract_field_value("15 August 2004", "en-IN", date_field, allow_llm=False)["value"],
            "2004-08-15",
        )

        text_field = {"label": "Full Name", "type": "text", "sensitive": False}
        self.assertEqual(
            extractor.extract_field_value("माहीत नाही", "mr-IN", text_field, allow_llm=False)["status"],
            "clarification_required",
        )

    def test_sensitive_field_rejected(self):
        with self.assertRaises(ValueError):
            extractor.extract_field_value(
                "1234 5678 9012",
                "en-IN",
                {"label": "Aadhaar Number", "type": "text", "sensitive": True},
                allow_llm=False,
            )

    def test_completion_phrase_check(self):
        self.assertTrue(extractor.is_completion_phrase("मी भरले आहे"))
        self.assertTrue(extractor.is_completion_phrase("मैंने भर दिया है"))
        self.assertTrue(extractor.is_completion_phrase("I have filled it"))
        self.assertFalse(extractor.is_completion_phrase("wait a minute"))


class BackendEndpointTests(unittest.TestCase):
    def setUp(self):
        self.client = backend_app.app.test_client()

    def test_health(self):
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        data = resp.get_json()
        self.assertEqual(data["status"], "ok")
        self.assertIn("mr-IN", data["supported_languages"])
        self.assertIn("hi-IN", data["supported_languages"])
        self.assertIn("en-IN", data["supported_languages"])
        self.assertEqual(data["stt_model"], "saaras:v4")

    def test_clarifications_repeat_the_question_and_explain_age(self):
        repeated_question, language, error = backend_app.resolve_speech_text(
            {
                "speech_type": "clarification",
                "reason_type": "silence",
                "language_code": "en-IN",
                "previous_question": "Please tell me your full name.",
            }
        )
        self.assertIsNone(error)
        self.assertEqual(language, "en-IN")
        self.assertIn("Please tell me your full name.", repeated_question)

        name_clarification, _, error = backend_app.resolve_speech_text(
            {
                "speech_type": "clarification",
                "reason_type": "silence",
                "language_code": "en-IN",
                "field_id": "full_name",
            }
        )
        self.assertIsNone(error)
        self.assertIn("first and last name", name_clarification)

        age_clarification, _, error = backend_app.resolve_speech_text(
            {
                "speech_type": "clarification",
                "reason_type": "unclear",
                "language_code": "en-IN",
                "field_id": "age",
            }
        )
        self.assertIsNone(error)
        self.assertIn("in years", age_clarification)

    @patch("app.requests.post")
    def test_speak_confirmation_and_sensitive_guard(self, mock_post):
        fake_wav = base64.b64encode(b"RIFFtestwavdata").decode("ascii")
        mock_resp = MagicMock()
        mock_resp.ok = True
        mock_resp.json.return_value = {"audios": [fake_wav]}
        mock_post.return_value = mock_resp

        with patch.dict(os.environ, {"SARVAM_API_KEY": "test_key_never_logged"}):
            resp = self.client.post(
                "/speak",
                json={
                    "speech_type": "confirmation",
                    "language_code": "mr-IN",
                    "confirmed_field_id": "full_name",
                    "confirmed_label": "Full Name",
                    "confirmed_value": "राहुल पाटील",
                    "next_field_id": "age",
                    "next_field_label": "Age",
                },
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.mimetype, "audio/wav")
            spoken = base64.b64decode(resp.headers["X-Spoken-Text-B64"]).decode("utf-8")
            self.assertIn("राहुल पाटील", spoken)
            self.assertIn("वय", spoken)

            # Sensitive confirmation must be blocked
            bad_resp = self.client.post(
                "/speak",
                json={
                    "speech_type": "confirmation",
                    "language_code": "en-IN",
                    "is_sensitive": True,
                    "confirmed_label": "Aadhaar",
                    "confirmed_value": "1234",
                },
            )
            self.assertEqual(bad_resp.status_code, 400)

    @patch("app.requests.post")
    def test_transcribe_multipart_and_sensitive_block(self, mock_post):
        mock_resp = MagicMock()
        mock_resp.ok = True
        mock_resp.json.return_value = {"transcript": "माझं नाव राहुल पाटील आहे", "language_code": "mr-IN"}
        mock_post.return_value = mock_resp

        with patch.dict(os.environ, {"SARVAM_API_KEY": "test_key_never_logged"}):
            resp = self.client.post(
                "/transcribe",
                data={
                    "file": (io.BytesIO(b"0" * 512), "recording.webm", "audio/webm"),
                    "language_code": "mr-IN",
                },
                content_type="multipart/form-data",
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.get_json()["transcript"], "माझं नाव राहुल पाटील आहे")

            # Verify sensitive audio flag is rejected
            bad_resp = self.client.post(
                "/transcribe",
                json={
                    "audio_base64": base64.b64encode(b"0" * 512).decode("ascii"),
                    "language_code": "en-IN",
                    "is_sensitive": True,
                },
            )
            self.assertEqual(bad_resp.status_code, 400)

    @patch("app.requests.post", side_effect=requests.exceptions.Timeout)
    def test_transcribe_timeout_is_reported(self, mock_post):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test_key_never_logged"}):
            resp = self.client.post(
                "/transcribe",
                data={
                    "file": (io.BytesIO(b"0" * 512), "recording.webm", "audio/webm"),
                    "language_code": "mr-IN",
                },
                content_type="multipart/form-data",
            )
        self.assertEqual(resp.status_code, 504)
        self.assertIn("timed out", resp.get_json()["error"])
        self.assertEqual(
            mock_post.call_args.kwargs["timeout"],
            backend_app.SARVAM_API_TIMEOUT_SECONDS,
        )

    def test_extract_endpoint_rejects_sensitive(self):
        resp = self.client.post(
            "/extract",
            json={
                "transcript": "1234 5678 9012",
                "language_code": "en-IN",
                "field": {"label": "Aadhaar Number", "type": "text", "sensitive": True},
            },
        )
        self.assertEqual(resp.status_code, 400)

    def test_check_completion_endpoint(self):
        resp = self.client.post(
            "/check-completion",
            json={"transcript": "मी भरले आहे", "language_code": "mr-IN"},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.get_json()["completed"])


if __name__ == "__main__":
    unittest.main()
