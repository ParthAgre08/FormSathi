import difflib
import json
import os
import re
from datetime import date

import requests

SARVAM_CHAT_URL = "https://api.sarvam.ai/v1/chat/completions"
DEFAULT_LLM_MODEL = "sarvam-105b"

DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

# Devanagari to approximate Latin transliteration for fuzzy matching against English options
DEVANAGARI_MAP = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo", "ऋ": "ri",
    "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "अं": "am", "अः": "ah",
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "क्ष": "ksh", "ज्ञ": "gya",
    "ा": "a", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "ृ": "ri",
    "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ं": "n", "ः": "h",
    "्": "", "ँ": "n", "ॅ": "e", "ॉ": "o", "़": "",
}

EN_UNITS = {
    "zero": 0, "oh": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11,
    "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
    "seventeen": 17, "eighteen": 18, "nineteen": 19,
}

EN_TENS = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}

# Full 0-100 Hindi + Marathi number words (Devanagari + common transliterated forms)
INDIC_NUMBERS_0_TO_100 = {
    "शून्य": 0, "शुन्य": 0, "झिरो": 0, "जीरो": 0,
    "एक": 1, "दो": 2, "दोन": 2, "तीन": 3, "चार": 4, "पाच": 5, "पाँच": 5, "पांच": 5,
    "सहा": 6, "छह": 6, "छे": 6, "सात": 7, "आठ": 8, "नऊ": 9, "नौ": 9,
    "दहा": 10, "दस": 10,
    "अकरा": 11, "ग्यारह": 11, "बारा": 12, "बारह": 12, "तेरा": 13, "तेरह": 13,
    "चौदा": 14, "चौदह": 14, "पंधरा": 15, "पंद्रह": 15, "सोळा": 16, "सोलह": 16,
    "सतरा": 17, "सत्रह": 17, "अठरा": 18, "अठारह": 18, "एकोणीस": 19, "उन्नीस": 19, "उनीस": 19,
    "वीस": 20, "बीस": 20,
    "एकवीस": 21, "इक्कीस": 21, "बावीस": 22, "बाईस": 22, "तेवीस": 23, "तेईस": 23,
    "चोवीस": 24, "चौबीस": 24, "पंचवीस": 25, "पच्चीस": 25, "सव्वीस": 26, "छब्बीस": 26,
    "सत्तावीस": 27, "सत्ताईस": 27, "अठ्ठावीस": 28, "अट्ठाईस": 28, "एकोणतीस": 29, "उनतीस": 29,
    "तीस": 30,
    "एकतीस": 31, "इकतीस": 31, "बत्तीस": 32, "तेहतीस": 33, "तैंतीस": 33,
    "चौतीस": 34, "चौंतीस": 34, "पस्तीस": 35, "पैंतीस": 35, "छत्तीस": 36,
    "सदतीस": 37, "सैंतीस": 37, "अडतीस": 38, "अड़तीस": 38, "एकोणचाळीस": 39, "उनतालीस": 39, "उन्तालीस": 39,
    "चाळीस": 40, "चालीस": 40,
    "एकेचाळीस": 41, "इकतालीस": 41, "बेचाळीस": 42, "बयालीस": 42, "त्रेचाळीस": 43, "तैंतालीस": 43,
    "चव्वेचाळीस": 44, "चौवालीस": 44, "पंचेचाळीस": 45, "पैंतालीस": 45, "सेहेचाळीस": 46, "छियालीस": 46,
    "सत्तेचाळीस": 47, "सैंतालीस": 47, "अठ्ठेचाळीस": 48, "अड़तालीस": 48, "एकोणपन्नास": 49, "उनचास": 49,
    "पन्नास": 50, "पचास": 50,
    "एक्कावन्न": 51, "इक्यावन": 51, "बावन्न": 52, "बावन": 52, "त्रेपन्न": 53, "तिरेपन": 53,
    "चोपन्न": 54, "चौवन": 54, "पंचावन्न": 55, "पचपन": 55, "छप्पन्न": 56, "छप्पन": 56,
    "सत्तावन्न": 57, "सत्तावन": 57, "अठ्ठावन्न": 58, "अट्ठावन": 58, "एकोणसाठ": 59, "उनसठ": 59,
    "साठ": 60,
    "एकसष्ठ": 61, "इकसठ": 61, "बासष्ठ": 62, "बासठ": 62, "त्रेसष्ठ": 63, "तिरेसठ": 63,
    "चौसष्ठ": 64, "चौंसठ": 64, "पासष्ठ": 65, "पैंसठ": 65, "सहासष्ठ": 66, "छियासठ": 66,
    "सदुसष्ठ": 67, "सड़सठ": 67, "अडुसष्ठ": 68, "अड़सठ": 68, "एकोणसत्तर": 69, "उनहत्तर": 69,
    "सत्तर": 70,
    "एकाहत्तर": 71, "इकहत्तर": 71, "बाहत्तर": 72, "बहत्तर": 72, "त्र्याहत्तर": 73, "तिहत्तर": 73,
    "चौऱ्याहत्तर": 74, "चौहत्तर": 74, "पंच्याहत्तर": 75, "पचहत्तर": 75, "शहात्तर": 76, "छिहत्तर": 76,
    "सत्याहत्तर": 77, "सतहत्तर": 77, "अठ्ठ्याहत्तर": 78, "अठहत्तर": 78, "एकोणऐंशी": 79, "उनासी": 79,
    "ऐंशी": 80, "अस्सी": 80,
    "एक्याऐंशी": 81, "इक्यासी": 81, "ब्याऐंशी": 82, "बयासी": 82, "त्र्याऐंशी": 83, "तिरासी": 83,
    "चौऱ्याऐंशी": 84, "चौरासी": 84, "पंच्याऐंशी": 85, "पचासी": 85, "शहाऐंशी": 86, "छियासी": 86,
    "सत्याऐंशी": 87, "सत्तासी": 87, "अठ्ठ्याऐंशी": 88, "अठासी": 88, "एकोणनव्वद": 89, "नवासी": 89,
    "नव्वद": 90, "नब्बे": 90,
    "एक्याण्णव": 91, "इक्यानवे": 91, "ब्याण्णव": 92, "बानवे": 92, "त्र्याण्णव": 93, "तिरानवे": 93,
    "चौऱ्याण्णव": 94, "चौरानवे": 94, "पंच्याण्णव": 95, "पचानवे": 95, "शहाण्णव": 96, "छियानवे": 96,
    "सत्याण्णव": 97, "सत्तानवे": 97, "अठ्ठ्याण्णव": 98, "अट्ठानवे": 98, "नव्व्याण्णव": 99, "निन्यानवे": 99,
    "शंभर": 100, "सौ": 100,
    # Common Latin transliterations for Hindi/Marathi numbers
    "ek": 1, "do": 2, "don": 2, "teen": 3, "char": 4, "pach": 5, "paach": 5,
    "chhe": 6, "saha": 6, "saat": 7, "aath": 8, "nau": 9, "das": 10, "daha": 10,
    "pandhra": 15, "pandrah": 15, "ekonis": 19, "unnis": 19, "vees": 20, "bees": 20,
    "pachis": 25, "pachchis": 25, "tees": 30, "chalis": 40, "pachas": 50, "pannas": 50,
}

MARATHI_HUNDREDS = {
    "एकशे": 100, "शंभर": 100,
    "दोनशे": 200, "तीनशे": 300, "चारशे": 400, "पाचशे": 500,
    "सहाशे": 600, "सातशे": 700, "आठशे": 800, "नऊशे": 900,
}

SCALE_WORDS = {
    "hundred": 100, "सौ": 100, "शे": 100,
    "thousand": 1000, "हजार": 1000, "हज़ार": 1000, "hajar": 1000, "hazaar": 1000,
    "lakh": 100000, "lakhs": 100000, "lac": 100000, "lacs": 100000, "लाख": 100000,
    "million": 1000000, "millions": 1000000,
    "crore": 10000000, "crores": 10000000, "करोड़": 10000000, "कोटी": 10000000, "करोड": 10000000,
}

FRACTION_PREFIX_WORDS = {
    "सव्वा": 1.25, "सवा": 1.25, "sawa": 1.25,
    "दीड": 1.5, "डेढ़": 1.5, "डेढ": 1.5, "dedh": 1.5,
    "अडीच": 2.5, "ढाई": 2.5, "dhai": 2.5,
}

HALF_ADD_WORDS = {"साडे", "साढ़े", "साढे", "sadhe", "sade"}

UNCERTAIN_TOKENS = {
    "yes", "no", "ok", "okay", "hello", "hi", "hmm", "hm", "uh", "um",
    "skip", "next", "cancel", "stop", "repeat", "idk", "dont know", "don't know",
    "not sure", "nothing", "none", "unknown",
    "हो", "होय", "नाही", "नको", "काय", "माहीत नाही", "माहित नाही", "पुढे", "थांबा",
    "हाँ", "हां", "नहीं", "पता नहीं", "मालूम नहीं", "आगे", "रुकिए",
}

AFFIRMATIVE_TOKENS = {
    "yes", "yeah", "yep", "yup", "true", "agree", "accepted", "accept",
    "check", "checked", "tick", "ticked", "confirm", "confirmed", "sure", "ok", "okay",
    "हो", "होय", "बरोबर", "मान्य", "सहमत",
    "हाँ", "हां", "जी", "सही", "सहमत", "ठीक",
}

NEGATIVE_TOKENS = {
    "no", "nope", "nah", "false", "disagree", "uncheck", "unchecked", "decline",
    "नाही", "नको", "असहमत",
    "नहीं", "ना", "असहमत",
}

MONTH_MAP = {
    "january": 1, "jan": 1, "जानेवारी": 1, "जनवरी": 1,
    "february": 2, "feb": 2, "फेब्रुवारी": 2, "फरवरी": 2,
    "march": 3, "mar": 3, "मार्च": 3,
    "april": 4, "apr": 4, "एप्रिल": 4, "अप्रैल": 4,
    "may": 5, "मे": 5, "मई": 5,
    "june": 6, "jun": 6, "जून": 6,
    "july": 7, "jul": 7, "जुलै": 7, "जुलाई": 7,
    "august": 8, "aug": 8, "ऑगस्ट": 8, "अगस्त": 8,
    "september": 9, "sep": 9, "sept": 9, "सप्टेंबर": 9, "सितंबर": 9,
    "october": 10, "oct": 10, "ऑक्टोबर": 10, "अक्टूबर": 10,
    "november": 11, "nov": 11, "नोव्हेंबर": 11, "नवंबर": 11,
    "december": 12, "dec": 12, "डिसेंबर": 12, "दिसंबर": 12,
}

# Helpful domain aliases for common Indian form dropdown options (districts & education)
OPTION_ALIASES = {
    "pune": ["pune", "पुणे", "पुण्या", "पुण्यात", "poona"],
    "mumbai": ["mumbai", "मुंबई", "मुंबईत", "bombay"],
    "nagpur": ["nagpur", "नागपूर", "नागपुर"],
    "nashik": ["nashik", "nasik", "नाशिक", "नासिक"],
    "jaipur": ["jaipur", "जयपूर", "जयपुर"],
    "lucknow": ["lucknow", "लखनऊ", "लखनौ"],
    "high-school": [
        "high school", "class 10", "10th", "tenth", "ssc", "matric",
        "दहावी", "दसवीं", "एसएससी", "हायस्कूल", "हाई स्कूल", "मॅट्रिक",
    ],
    "higher-secondary": [
        "higher secondary", "class 12", "12th", "twelfth", "hsc", "junior college", "intermediate",
        "बारावी", "बारहवीं", "एचएससी", "उच्च माध्यमिक", "इंटरमीडिएट",
    ],
    "diploma": ["diploma", "polytechnic", "डिप्लोमा", "पॉलिटेक्निक"],
    "undergraduate": [
        "undergraduate", "under graduate", "graduation", "graduate", "bachelor", "bachelors",
        "degree", "college", "btech", "b tech", "be", "b e", "bsc", "b sc", "bcom", "b com",
        "ba", "b a", "bca", "bba",
        "first year", "second year", "third year", "final year", "fourth year",
        "1st year", "2nd year", "3rd year", "4th year",
        "तिसरे वर्ष", "तिसऱ्या वर्षात", "दुसरे वर्ष", "पहिले वर्ष", "तृतीय वर्ष", "तीसरा साल", "दूसरा साल",
        "पदवी", "ग्रॅज्युएशन", "ग्रेजुएशन", "स्नातक", "बीए", "बीएससी", "बीकॉम", "बीटेक",
    ],
    "postgraduate": [
        "postgraduate", "post graduate", "pg", "master", "masters", "msc", "m sc",
        "mtech", "m tech", "mba", "ma", "m a", "mcom", "mca",
        "पदव्युत्तर", "मास्टर्स", "स्नातकोत्तर", "पीजी",
    ],
}

COMPLETION_PHRASES = {
    "done", "filled", "completed", "finished", "continue", "next", "proceed", "ready",
    "i have filled it", "i filled it", "filled it", "it is filled", "it's filled",
    "मी भरले आहे", "मी भरलं आहे", "भरले आहे", "भरलं आहे", "भरले", "भरलं",
    "पूर्ण केले", "झाले", "झालं", "पुढे चला", "पुढे जा", "पुढे", "कंटिन्यू",
    "मैंने भर दिया है", "मैंने भर दिया", "भर दिया है", "भर दिया", "हो गया", "हो गया है",
    "पूरा हो गया", "आगे बढ़ें", "आगे चलिए", "आगे",
}


def normalize_digits(text):
    return str(text or "").translate(DEVANAGARI_DIGITS)


def clean_whitespace(text):
    return re.sub(r"\s+", " ", str(text or "")).strip()


def normalize_for_match(text):
    text = normalize_digits(text).lower()
    text = re.sub(r"[,।.!?;:'\"()\[\]{}₹$]+", " ", text)
    return clean_whitespace(text)


def transliterate_devanagari(text):
    out = []
    for ch in normalize_digits(text).lower():
        if ch in DEVANAGARI_MAP:
            out.append(DEVANAGARI_MAP[ch])
        elif ch.isalnum() or ch.isspace():
            out.append(ch)
        else:
            out.append(" ")
    return clean_whitespace("".join(out))


def is_uncertain_utterance(text):
    norm = normalize_for_match(text)
    if not norm:
        return True
    if norm in UNCERTAIN_TOKENS:
        return True
    return False


def parse_spoken_number(text):
    """
    Parse numbers from English, Hindi, or Marathi speech, including Devanagari digits,
    scales (hundred/thousand/lakh/crore), and Indian fractional prefixes (diid/dedh/adich/dhai).
    Returns int or float (int when whole), or None if no number can be extracted reliably.
    """
    norm = normalize_digits(text).lower()
    norm = norm.replace("₹", " ").replace("rs.", " ").replace("rs", " ")
    # Remove thousands commas inside digits like 2,00,000 or 180,000
    norm = re.sub(r"(?<=\d),(?=\d)", "", norm)
    norm = re.sub(r"[।.!?;:'\"()\[\]{}]+", " ", norm)

    # First check direct numeric pattern optionally followed by scale word (e.g. "2 lakh", "1.5 लाख")
    direct_scale = re.search(
        r"\b(\d+(?:\.\d+)?)\s*(hundred|thousand|lakh|lakhs|lac|lacs|million|crore|crores|सौ|शे|हजार|हज़ार|लाख|करोड़|कोटी|करोड)\b",
        norm,
    )
    if direct_scale:
        base_num = float(direct_scale.group(1))
        scale = SCALE_WORDS[direct_scale.group(2)]
        val = base_num * scale
        return int(val) if val.is_integer() else round(val, 2)

    # Token-based parsing for word numbers (e.g. "two lakh fifty thousand", "दीड लाख", "एकोणीस")
    tokens = [t for t in re.split(r"[\s-]+", norm) if t]

    total = 0.0
    current = 0.0
    found_any = False
    i = 0

    while i < len(tokens):
        tok = tokens[i]

        if tok in {"and", "a", "rupees", "rupee", "inr", "रुपये", "रुपया", "वर्ष", "वर्षे", "साल", "years", "year", "old"}:
            i += 1
            continue

        # Handle "साडे दोन लाख" / "साढ़े तीन लाख" -> (num + 0.5) * scale
        if tok in HALF_ADD_WORDS and i + 1 < len(tokens):
            nxt = tokens[i + 1]
            nxt_val = None
            if re.fullmatch(r"\d+(?:\.\d+)?", nxt):
                nxt_val = float(nxt)
            elif nxt in EN_UNITS:
                nxt_val = float(EN_UNITS[nxt])
            elif nxt in INDIC_NUMBERS_0_TO_100:
                nxt_val = float(INDIC_NUMBERS_0_TO_100[nxt])
            if nxt_val is not None:
                current += nxt_val + 0.5
                found_any = True
                i += 2
                continue

        if tok in FRACTION_PREFIX_WORDS:
            current += FRACTION_PREFIX_WORDS[tok]
            found_any = True
            i += 1
            continue

        if tok in MARATHI_HUNDREDS:
            current += MARATHI_HUNDREDS[tok]
            found_any = True
            i += 1
            continue

        if re.fullmatch(r"\d+(?:\.\d+)?", tok):
            current += float(tok)
            found_any = True
            i += 1
            continue

        if tok in EN_UNITS:
            current += EN_UNITS[tok]
            found_any = True
            i += 1
            continue

        if tok in EN_TENS:
            current += EN_TENS[tok]
            found_any = True
            i += 1
            continue

        if tok in INDIC_NUMBERS_0_TO_100:
            current += INDIC_NUMBERS_0_TO_100[tok]
            found_any = True
            i += 1
            continue

        if tok in SCALE_WORDS:
            scale = SCALE_WORDS[tok]
            if scale == 100:
                current = (current if current > 0 else 1.0) * 100
            else:
                total += (current if current > 0 else 1.0) * scale
                current = 0.0
            found_any = True
            i += 1
            continue

        # If we already accumulated a valid number and encounter unrelated words after, keep going
        # unless it's a pure non-number token in between two separate numbers (avoid merging "2 3").
        if found_any and current > 0 and total == 0:
            # Check if any later scale word exists; if not, stop at first complete number phrase
            has_later_scale = any(t in SCALE_WORDS for t in tokens[i + 1 :])
            if not has_later_scale:
                break
        i += 1

    if found_any:
        val = total + current
        return int(val) if float(val).is_integer() else round(val, 2)

    # Fallback: standalone digits anywhere in text
    digit_match = re.search(r"\b(\d+(?:\.\d+)?)\b", norm)
    if digit_match:
        val = float(digit_match.group(1))
        return int(val) if val.is_integer() else val

    return None


def extract_name_or_text(transcript, field_id=None, field_label=""):
    text = clean_whitespace(transcript)
    if is_uncertain_utterance(text):
        return None

    # Strip trailing punctuation and polite suffixes
    cleaned = re.sub(r"[।.!?]+$", "", text).strip()

    # English conversational wrappers
    en_patterns = [
        r"^(?:hi|hello|hey)?\s*(?:my\s+full\s+name\s+is|my\s+name\s+is|full\s+name\s+is|name\s+is|i\s+am|i'm|this\s+is|it\s+is|it's|call\s+me)\s+",
    ]
    # Hindi conversational wrappers
    hi_patterns = [
        r"^(?:नमस्ते|नमस्कार)?\s*(?:मेरा\s+पूरा\s+नाम|मेरा\s+नाम|पूरा\s+नाम|नाम|मैं)\s+",
    ]
    # Marathi conversational wrappers
    mr_patterns = [
        r"^(?:नमस्कार)?\s*(?:माझं\s+पूर्ण\s+नाव|माझे\s+पूर्ण\s+नाव|माझं\s+नाव|माझे\s+नाव|पूर्ण\s+नाव|नाव|मी)\s+",
    ]

    for pattern in en_patterns + hi_patterns + mr_patterns:
        updated = re.sub(pattern, "", cleaned, flags=re.IGNORECASE).strip()
        if updated and len(updated) < len(cleaned):
            cleaned = updated

    # Strip trailing copula verbs in Hindi / Marathi (e.g. "... आहे", "... है", "... हूँ")
    cleaned = re.sub(
        r"\s+(?:आहे|हैं|हूँ|हूं|है|असे\s+आहे|असं\s+आहे|जी)$",
        "",
        cleaned,
        flags=re.IGNORECASE,
    ).strip()

    # Also strip generic "<field_label> is ..." wrapper for non-name text fields
    if field_id != "full_name" and field_label:
        label_esc = re.escape(field_label.strip())
        cleaned = re.sub(
            rf"^(?:my\s+|the\s+)?{label_esc}\s+(?:is|आहे|है)\s+",
            "",
            cleaned,
            flags=re.IGNORECASE,
        ).strip()

    cleaned = re.sub(r"^[,\-:]+|[,\-:।.!?]+$", "", cleaned).strip()

    if not cleaned or is_uncertain_utterance(cleaned):
        return None

    # Capitalize ASCII names nicely (e.g., "rahul patil" -> "Rahul Patil")
    if field_id == "full_name" and re.fullmatch(r"[a-z\s.']+", cleaned):
        cleaned = " ".join(part.capitalize() for part in cleaned.split())

    return cleaned


def _strip_option_fillers(text):
    norm = normalize_for_match(text)
    fillers = [
        r"\b(?:i\s+live\s+in|i\s+am\s+from|from|district\s+is|my\s+district\s+is|i\s+am\s+currently\s+studying\s+in|currently\s+studying\s+in|studying\s+in|i\s+am\s+in|education\s+is|my\s+education\s+is|selected|select|choose)\b",
        r"(?:माझा\s+जिल्हा|मी|जिल्ह्यात|जिल्हा|राहतो|राहते|मध्ये|शिक्षण|शिकत\s+आहे|आहे)",
        r"(?:मेरा\s+जिला|मैं|जिले\s+में|जिले|जिला|में\s+रहता\s+हूं|में\s+रहती\s+हूं|रहता\s+हूँ|रहती\s+हूँ|पढ़\s+रहा\s+हूं|पढ़\s+रही\s+हूं|है|हूँ|हूं)",
    ]
    cleaned = norm
    for pat in fillers:
        cleaned = re.sub(pat, " ", cleaned, flags=re.IGNORECASE)
    return clean_whitespace(cleaned)


def match_option(transcript, options):
    """
    Match spoken transcript against a list of option dicts: [{"value": ..., "text": ...}].
    Returns (matched_option_dict, confidence, reason) or (None, 0.0, reason).
    """
    if not options:
        return None, 0.0, "No selectable options found for this field."

    valid_options = [
        opt for opt in options
        if isinstance(opt, dict) and (str(opt.get("value", "")).strip() or str(opt.get("text", "")).strip())
    ]
    if not valid_options:
        return None, 0.0, "No valid options available."

    raw_norm = normalize_for_match(transcript)
    if is_uncertain_utterance(raw_norm):
        return None, 0.0, "Could not understand which option you want."

    stripped = _strip_option_fillers(transcript)
    candidates_text = [raw_norm]
    if stripped and stripped != raw_norm:
        candidates_text.insert(0, stripped)

    # Also add Devanagari-transliterated versions
    translit_raw = transliterate_devanagari(raw_norm)
    translit_stripped = transliterate_devanagari(stripped) if stripped else ""
    for extra in (translit_stripped, translit_raw):
        if extra and extra not in candidates_text:
            candidates_text.append(extra)

    # 1. Exact text / value match
    for opt in valid_options:
        opt_val = normalize_for_match(opt.get("value", ""))
        opt_txt = normalize_for_match(opt.get("text", ""))
        for cand in candidates_text:
            if cand and (cand == opt_txt or (opt_val and cand == opt_val)):
                return opt, 1.0, ""

    # 2. Known alias table match (handles Marathi/Hindi district names and education phrases like "third year")
    alias_hits = []
    for opt in valid_options:
        opt_val = normalize_for_match(opt.get("value", ""))
        opt_txt = normalize_for_match(opt.get("text", ""))
        aliases = set()
        for key, alias_list in OPTION_ALIASES.items():
            if key == opt_val or key in opt_txt or opt_val == key:
                aliases.update(normalize_for_match(a) for a in alias_list)
        if not aliases:
            continue
        for cand in candidates_text:
            for alias in aliases:
                if alias and (cand == alias or re.search(rf"(?<!\w){re.escape(alias)}(?!\w)", cand)):
                    alias_hits.append((opt, len(alias)))
                    break

    if alias_hits:
        # Prefer longest/most specific alias hit
        alias_hits.sort(key=lambda item: item[1], reverse=True)
        top_opt = alias_hits[0][0]
        distinct_opts = {id(item[0]) for item in alias_hits if item[1] == alias_hits[0][1]}
        if len(distinct_opts) == 1:
            return top_opt, 0.92, ""

    # 3. Substring / word containment match
    substring_hits = []
    for opt in valid_options:
        opt_txt = normalize_for_match(opt.get("text", ""))
        opt_val = normalize_for_match(opt.get("value", ""))
        # Remove parenthetical notes like "(Class 10)" for cleaner core matching
        opt_core = clean_whitespace(re.sub(r"\([^)]*\)", "", opt_txt))
        targets = [t for t in {opt_txt, opt_core, opt_val} if len(t) >= 2]
        for target in targets:
            for cand in candidates_text:
                if target in cand or (len(cand) >= 3 and cand in target):
                    substring_hits.append((opt, len(target)))
                    break

    if substring_hits:
        substring_hits.sort(key=lambda item: item[1], reverse=True)
        distinct_opts = {id(item[0]) for item in substring_hits if item[1] == substring_hits[0][1]}
        if len(distinct_opts) == 1:
            return substring_hits[0][0], 0.85, ""

    # 4. Fuzzy similarity (handles slight STT/transliteration variations like "poone" -> "pune")
    best_opt = None
    best_score = 0.0
    second_score = 0.0
    for opt in valid_options:
        opt_txt = normalize_for_match(opt.get("text", ""))
        opt_core = clean_whitespace(re.sub(r"\([^)]*\)", "", opt_txt))
        opt_val = normalize_for_match(opt.get("value", ""))
        opt_scores = []
        for target in [t for t in (opt_txt, opt_core, opt_val) if t]:
            for cand in candidates_text:
                if not cand:
                    continue
                opt_scores.append(difflib.SequenceMatcher(None, cand, target).ratio())
                # Also compare token-by-token so short answers match inside longer utterances
                for word in cand.split():
                    if len(word) >= 3:
                        opt_scores.append(difflib.SequenceMatcher(None, word, target).ratio())
        score = max(opt_scores) if opt_scores else 0.0
        if score > best_score:
            second_score = best_score
            best_score = score
            best_opt = opt
        elif score > second_score:
            second_score = score

    if best_opt and best_score >= 0.78 and (best_score - second_score) >= 0.05:
        return best_opt, round(best_score, 2), ""

    return None, 0.0, "Spoken answer did not match any available option."


def parse_checkbox_value(transcript):
    norm = normalize_for_match(transcript)
    if not norm:
        return None
    words = set(norm.split())
    has_yes = bool(words & AFFIRMATIVE_TOKENS) or norm in AFFIRMATIVE_TOKENS
    has_no = bool(words & NEGATIVE_TOKENS) or norm in NEGATIVE_TOKENS
    if has_yes and not has_no:
        return True
    if has_no and not has_yes:
        return False
    return None


def parse_date_value(transcript):
    norm = normalize_digits(transcript).lower()
    norm = re.sub(r"[।,!?]+", " ", norm)

    # ISO YYYY-MM-DD
    iso_match = re.search(r"\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b", norm)
    if iso_match:
        y, m, d = int(iso_match.group(1)), int(iso_match.group(2)), int(iso_match.group(3))
        try:
            return date(y, m, d).isoformat()
        except ValueError:
            return None

    # DD/MM/YYYY or DD-MM-YYYY
    dmy_match = re.search(r"\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b", norm)
    if dmy_match:
        d, m, y = int(dmy_match.group(1)), int(dmy_match.group(2)), int(dmy_match.group(3))
        try:
            return date(y, m, d).isoformat()
        except ValueError:
            return None

    # Natural month name: "15 August 2004" or "August 15 2004"
    for month_name, month_num in MONTH_MAP.items():
        if month_name in norm:
            pat1 = re.search(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+{re.escape(month_name)}\s+(\d{{4}})\b", norm)
            if pat1:
                try:
                    return date(int(pat1.group(2)), month_num, int(pat1.group(1))).isoformat()
                except ValueError:
                    return None
            pat2 = re.search(rf"\b{re.escape(month_name)}\s+(\d{{1,2}})(?:st|nd|rd|th)?\s+(\d{{4}})\b", norm)
            if pat2:
                try:
                    return date(int(pat2.group(2)), month_num, int(pat2.group(1))).isoformat()
                except ValueError:
                    return None

    return None


def _validate_number_constraints(num_val, field):
    if num_val is None:
        return None, "Could not detect a valid number in your answer."

    min_raw = field.get("min")
    max_raw = field.get("max")

    if min_raw not in (None, ""):
        try:
            min_v = float(min_raw)
            if num_val < min_v:
                return None, f"Value {num_val} is below the minimum allowed ({min_raw})."
        except (TypeError, ValueError):
            pass

    if max_raw not in (None, ""):
        try:
            max_v = float(max_raw)
            if num_val > max_v:
                return None, f"Value {num_val} exceeds the maximum allowed ({max_raw})."
        except (TypeError, ValueError):
            pass

    return str(num_val), ""


def _llm_extract_fallback(transcript, language_code, field):
    """
    Optional Sarvam LLM fallback for complex natural-language utterances when
    deterministic parsing is uncertain. Never runs on sensitive fields and
    always post-validates the returned value.
    """
    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        return None

    enabled = os.getenv("ENABLE_LLM_EXTRACTION", "true").strip().lower()
    if enabled in {"0", "false", "no", "off"}:
        return None

    model = os.getenv("SARVAM_LLM_MODEL", DEFAULT_LLM_MODEL).strip() or DEFAULT_LLM_MODEL
    options = field.get("options") or []
    options_summary = [
        {"value": o.get("value", ""), "text": o.get("text", "")}
        for o in options[:30]
        if isinstance(o, dict) and (o.get("value") or o.get("text"))
    ]

    system_prompt = (
        "You extract ONLY the requested form field value from a user's spoken transcript. "
        "Never invent missing facts. For dropdown/radio fields, ONLY pick one exact option value "
        "from the provided options list, or return status 'clarification_required'. "
        "For numbers, convert spoken words (English, Hindi, Marathi) to digits. "
        "Reply ONLY with valid JSON: "
        '{"status": "success"|"clarification_required", "value": "<extracted value or empty>", "reason": "<short reason if unclear>"}'
    )

    user_payload = {
        "language_code": language_code,
        "field_label": field.get("label", ""),
        "field_type": field.get("type", "text"),
        "field_id": field.get("field_id"),
        "min": field.get("min"),
        "max": field.get("max"),
        "options": options_summary,
        "transcript": transcript,
    }

    try:
        resp = requests.post(
            SARVAM_CHAT_URL,
            headers={
                "api-subscription-key": api_key,
                "Content-Type": "application/json",
            },
            json={
                "model": model,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
                ],
                "temperature": 0,
                "max_tokens": 180,
                "reasoning_effort": "none",
            },
            timeout=12,
        )
        if not resp.ok:
            return None
        data = resp.json()
        content = (
            data.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
            .strip()
        )
        if not content:
            return None
        # Strip markdown fences if present
        content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.IGNORECASE).strip()
        parsed = json.loads(content)
        if not isinstance(parsed, dict) or parsed.get("status") != "success":
            return None
        return parsed.get("value")
    except Exception:
        return None


def extract_field_value(transcript, language_code, field, allow_llm=True):
    """
    Extract and validate a structured form value from natural-language speech.

    Returns a dict:
      {
        "status": "success" | "clarification_required",
        "value": <str | bool | None>,
        "display_value": <str>,
        "confidence": <float>,
        "reason": <str>,
      }
    """
    if not isinstance(field, dict):
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": "Invalid field metadata.",
        }

    if field.get("sensitive"):
        raise ValueError("Sensitive fields must never be extracted or processed.")

    clean_transcript = clean_whitespace(transcript)
    field_type = str(field.get("type", "text")).strip().lower()

    if field_type == "checkbox":
        cb_val = parse_checkbox_value(clean_transcript)
        if cb_val is not None:
            return {
                "status": "success",
                "value": cb_val,
                "display_value": "Yes" if cb_val else "No",
                "confidence": 0.95,
                "reason": "",
            }
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": "Please say yes or no for this checkbox.",
        }

    if not clean_transcript or is_uncertain_utterance(clean_transcript):
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": "No clear answer was detected. Please repeat your answer.",
        }

    field_id = field.get("field_id")
    field_label = str(field.get("label", "")).strip()
    options = field.get("options") or []

    # 1. Dropdown / Select / Radio
    if field_type in {"dropdown", "select", "select-one", "radio"}:
        matched, conf, reason = match_option(clean_transcript, options)
        if matched:
            val = str(matched.get("value", ""))
            disp = str(matched.get("text") or val).strip()
            return {
                "status": "success",
                "value": val,
                "display_value": disp,
                "confidence": conf,
                "reason": "",
            }
        if allow_llm:
            llm_val = _llm_extract_fallback(clean_transcript, language_code, field)
            if llm_val:
                matched_llm, conf_llm, _ = match_option(str(llm_val), options)
                if matched_llm:
                    val = str(matched_llm.get("value", ""))
                    disp = str(matched_llm.get("text") or val).strip()
                    return {
                        "status": "success",
                        "value": val,
                        "display_value": disp,
                        "confidence": max(0.8, conf_llm),
                        "reason": "",
                    }
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": reason or "Could not match your answer to the available options.",
        }

    # 2. Number
    if field_type == "number":
        num_val = parse_spoken_number(clean_transcript)
        if num_val is None and allow_llm:
            llm_val = _llm_extract_fallback(clean_transcript, language_code, field)
            if llm_val is not None:
                num_val = parse_spoken_number(str(llm_val))
        validated, err_reason = _validate_number_constraints(num_val, field)
        if validated is not None:
            return {
                "status": "success",
                "value": validated,
                "display_value": validated,
                "confidence": 0.95,
                "reason": "",
            }
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": err_reason,
        }

    # 3. Date
    if field_type == "date":
        iso_date = parse_date_value(clean_transcript)
        if iso_date is None and allow_llm:
            llm_val = _llm_extract_fallback(clean_transcript, language_code, field)
            if llm_val:
                iso_date = parse_date_value(str(llm_val))
        if iso_date:
            return {
                "status": "success",
                "value": iso_date,
                "display_value": iso_date,
                "confidence": 0.92,
                "reason": "",
            }
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": "Could not understand the date. Please say day, month, and year.",
        }

    # 5. Text / Textarea / Email / Tel / URL
    extracted = extract_name_or_text(
        clean_transcript, field_id=field_id, field_label=field_label
    )
    if not extracted and allow_llm:
        llm_val = _llm_extract_fallback(clean_transcript, language_code, field)
        if llm_val and isinstance(llm_val, str) and not is_uncertain_utterance(llm_val):
            extracted = clean_whitespace(llm_val)

    if not extracted:
        return {
            "status": "clarification_required",
            "value": None,
            "display_value": "",
            "confidence": 0.0,
            "reason": "Could not extract a clear value. Please repeat your answer.",
        }

    if field_type == "email":
        email_candidate = extracted.replace(" at ", "@").replace(" dot ", ".").replace(" ", "")
        if "@" not in email_candidate or "." not in email_candidate.split("@")[-1]:
            return {
                "status": "clarification_required",
                "value": None,
                "display_value": "",
                "confidence": 0.0,
                "reason": "Could not detect a valid email address.",
            }
        extracted = email_candidate.lower()

    return {
        "status": "success",
        "value": extracted,
        "display_value": extracted,
        "confidence": 0.9,
        "reason": "",
    }


def is_completion_phrase(transcript):
    """
    Check if a short transcript from the optional sensitive-field confirmation mic
    indicates the user has finished manual entry. Never extracts field values.
    """
    norm = normalize_for_match(transcript)
    if not norm:
        return False
    if norm in COMPLETION_PHRASES:
        return True
    return any(
        re.search(rf"(?<!\w){re.escape(phrase)}(?!\w)", norm)
        for phrase in COMPLETION_PHRASES
    )
