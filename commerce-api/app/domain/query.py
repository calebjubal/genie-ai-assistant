"""Turns a loose search phrase into filters and words to match.

Why: we do not control how other assistants call the search tool. Many pass the
user's sentence as the query. "biryani without peanuts" must not search for peanuts.
"""

import re
import unicodedata
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from difflib import get_close_matches
from typing import Literal

from app.domain.profile import ALLERGEN_PATTERN, Diet, normalise_allergens, normalise_diet, singular

_FILLER = frozenset(
    "a an the and or of for with to me i im am is my some something any anything food foods dish meal "
    "lunch dinner breakfast snack order get want need please nice good best under below than less more two one that "
    "in within max rs inr rupees minute min arrive delivery veg vegetarian jain light tasty near from their whatever "
    "not at most up upto around about approx over above price cost low very really extra medium small mini "
    "restaurant place friendly allergic allergy office party home people person family friend kid team tonight today "
    "now".split()
)
_SYNONYMS = {"sweet": "dessert", "mithai": "dessert", "meetha": "dessert", "noodle": "noodles", "idly": "idli"}

# "Cashew nuts" and "dairy products" are one name each. Without the second word, the rest of a list was lost.
_TAIL = r"(?:[\s-]+(?:nuts?|products?|flour|sauce|whites?|yolks?|seeds?)\b)?"
_WORD = rf"(?:(?:tree|shell|sea|pea|ground)[\s-])?[a-z]+{_TAIL}"
# After "no", the first word can be anything. After "or" it still belongs to the
# "no". After a comma or "and" it only does if it is an allergen, because
# "no peanuts, spicy" does not mean spicy is an allergy.
_AVOID = re.compile(
    rf"\b(?:no|without|allergic to|avoid)\s+"
    rf"({_WORD}(?:(?:\s*,\s*|\s+)or\s+{_WORD}|(?:\s*,\s*(?:and\s+)?|\s+and\s+){ALLERGEN_PATTERN}\b{_TAIL})*)",
    re.ASCII,
)
# --- Hindi letters in a chat message ----------------------------------------

_WORDS = {
    word: english
    for english, words in {
        "peanut": "मूंगफली मुंगफली मूगफली पीनट पीनट्स",
        "cashew": "काजू",
        "almond": "बादाम",
        "walnut": "अखरोट",
        "pistachio": "पिस्ता",
        "nuts": "नट नट्स",
        "milk": "दूध मिल्क",
        "dairy": "डेयरी डेरी",
        "curd": "दही",
        "butter": "मक्खन बटर",
        "ghee": "घी",
        "paneer": "पनीर",
        "cheese": "चीज",
        "egg": "अंडा अंडे अंडों अण्डा अण्डे एग एग्स",
        "prawn": "झींगा झींगे झिंगा प्रॉन प्रॉन्स",
        "crab": "केकड़ा",
        "shellfish": "शेलफिश",
        "wheat": "गेहूं गेंहू",
        "maida": "मैदा",
        "gluten": "ग्लूटेन",
        "soy": "सोया सोय",
        "allergy": "एलर्जी एलर्जिक अलर्जी ऐलर्जी",
        "se": "से",
        "ki": "की",
        "hai": "है",
        "and": "और",
        "without": "बिना",
        "no": "नो",
        "nahi": "नहीं",
        "main": "मैं",
        "hum": "हम",
        "veg": "वेज",
        "nonveg": "नॉनवेज",
        "vegetarian": "शाकाहारी वेजिटेरियन",
        "jain": "जैन",
    }.items()
    for word in words.split()
}


def _plain(text: str) -> str:
    """One way to write each word: without the two signs that people and speech models set differently."""
    return unicodedata.normalize("NFD", text).replace("\u0901", "\u0902").replace("\u093c", "")


_HINDI = {_plain(word): english for word, english in _WORDS.items()}


def _readable(message: str) -> str:
    """The message in lower case, with the Hindi words that matter for safety in Latin letters.

    Why (M5): LiveKit wrote "Mujhe moongphali se allergy hai" partly in Hindi letters, and people
    type them too. The patterns below know only Latin letters, so the allergy was missed.
    """
    text = _plain(message.lower().replace("\u2019", "'"))
    return re.sub(r"[\u0900-\u0963\u0966-\u097f]+", lambda word: _HINDI.get(word[0], word[0]), text)


# --- Allergies in a chat message ---------------------------------------------

# In a list of allergies, "peanut butter" is peanut. In a search, "no peanut butter chicken" may be two things.
_KNOWN = (
    rf"{ALLERGEN_PATTERN}\b(?:(?:(?<=peanut)|(?<=almond)|(?<=cashew)|(?<=soy)|(?<=soya))\s+(?:butter|milk)\b)?{_TAIL}"
)
_MORE_KNOWN = rf"(?:(?:\s*,\s*(?:and\s+)?|\s+(?:and|or|&)\s+){_KNOWN})*"
# Names of allergens themselves. "No paneer" is a wish about one dish, not a dairy allergy.
_NAMED = r"(?:pea|ground|tree[\s-]?)?nuts?\b|(?:gluten|dairy|lactose|milk|soya?|eggs?|shellfish)\b"
_FIRST = rf"(?:{_KNOWN}|{_WORD})"
_NOT_ALLERGIC = re.compile(
    rf"(?:\bnot|n't|\bnever|\bno longer)\s+(?:\w+\s+)?allergic\s+to\s+{_FIRST}{_MORE_KNOWN}"
    rf"|\bno\s+{_KNOWN}{_MORE_KNOWN}\s+allerg\w*"
)
_ALLERGIES = [
    re.compile(pattern)
    for pattern in (
        # Here the first word can be anything: an allergen we do not track must be kept too.
        r"\b(?:allergic|allergy|allergies)\s+to\s+(?:(?:any|all|the|most)\s+)?"
        rf"({_FIRST}(?:\s+or\s+{_WORD})?{_MORE_KNOWN})",
        rf"\ballerg(?:y|ies)\s*(?::|-|is|are)\s*({_KNOWN}{_MORE_KNOWN})",
        rf"\b({_KNOWN}{_MORE_KNOWN})\s+(?:se\s+|ki\s+)?(?:allerg|intoleran)\w*",
        rf"\ballergy\s+hai\s+({_KNOWN}{_MORE_KNOWN})",
        rf"\b(?:can't|cant|cannot|can not)\s+(?:eat|have|take|tolerate)\s+(?:any\s+)?({_KNOWN}{_MORE_KNOWN})",
        rf"\b(?:no|without|avoid)\s+(?:any\s+)?((?:{_NAMED}){_TAIL}{_MORE_KNOWN})",
        rf"\b({_NAMED})[\s-]free\b",
    )
]
_NOT_A_FOOD = _FILLER | {"it", "that", "this", "them", "these", "those", "you", "anything", "nothing", "everything"}


def mentioned_allergies(message: str) -> list[str]:
    """Allergens a person says they must avoid, in the dataset's names.

    Why in code (M5): Genie's model should pass these on by itself. If it forgets, the
    user must still be safe, so the API reads the message too and does not rely on it.
    """
    text = _NOT_ALLERGIC.sub(" ", _readable(message))
    names = [match.group(1) for pattern in _ALLERGIES for match in pattern.finditer(text)]
    words = [word for name in names for word in re.split(r"\s*,\s*(?:and\s+)?|\s+(?:and|or|&)\s+", name)]
    return normalise_allergens(word for word in words if word not in _NOT_A_FOOD)


_SAYS_ALLERGIC = re.compile(
    r"\b(?:se|ki)\s+allerg\w*|\ballergy\s+hai\b|\b(?:am|i'm|im|is|are)\s+(?:\w+\s+)?allergic\b"
    r"|\b(?:have|has|got)\s+(?:an?|some)\s+(?:\w+\s+)?allerg(?:y|ies)\b"
)
_NO_ALLERGY = re.compile(r"\bn(?:o|ot|ahi|ahin|either|ever)\b|n't\b")


def unclear_allergy(message: str) -> bool:
    """True if somebody says they are allergic, but no food can be found in it.

    Why: speech recognition once made "moong police" of "moongphali", which is peanut. The
    allergy was gone without a trace, so Genie has to ask instead of suggesting a dish (M5).
    """
    text = _readable(message)
    return bool(_SAYS_ALLERGIC.search(text)) and not _NO_ALLERGY.search(text) and not mentioned_allergies(message)


# Only what somebody says about themselves. "Veg biryani" is a dish, and "we are not veg" is no diet.
_DIET = re.compile(
    r"\b(?:(?:i'?m|i am|we'?re|we are|main|hum)|(?:i|we) (?:only |just )?eat(?: only| just)?)\s+"
    r"(?:(?:a|an|all|both|pure|strict|strictly|only|shudh)\s+)*"
    r"(non[\s-]?veg(?:etarian)?|veg(?:etarian)?|jain|eggetarian)s?\b"
)


def stated_diet(message: str) -> Diet | None:
    """The diet a visitor says they have. Why in code (M5): the same as for allergies above."""
    found = _DIET.findall(_readable(message))
    return normalise_diet(found[-1]) if found else None


# --- Limits and tastes in a search -------------------------------------------

_CURRENCY = r"(?:₹|\brs\.?|\binr\b|\brupees\b)"
_NUMBER = r"(\d[\d,]*k?)(?!\w)"
_AT_MOST = (
    r"\b(?:under|below|less th[ae]n|cheaper than|within|max(?:imum)?(?: of)?|up\s?to|(?:no|not) more than|"
    r"not (?:over|above)|at most|around|about|approx(?:imately)?|roughly|budget(?: of| is)?)"
)
_SPICY = r"(?:spicy|spice|hot|teekha|tikha)"
# "2 mini dosas" is not two minutes.
_MINUTES = re.compile(r"\b(\d{1,3})\s*min(?:ute)?s?\b")
_HOURS = re.compile(r"\b(half(?: an)?|an?|one|two|three|\d(?:\.\d)?)[\s-]*(?:hours?|hrs?)\b")
_HOUR_WORDS = {"half": 0.5, "half an": 0.5, "a": 1, "an": 1, "one": 1, "two": 2, "three": 3}
# Not something we can filter by, and "within 2 km" must not become ₹2.
_IGNORED = re.compile(
    rf"(?:{_AT_MOST}\s*)?(\d[\d.]*\s*(?:km|kms|kilomet\w*)\b)"
    rf"|(?<!not )(?<!no )\b(?:over|above|more than|at least)\s*{_CURRENCY}?\s*{_NUMBER}"
)
_PRICES = (
    re.compile(rf"(?:{_AT_MOST}\s*)?{_CURRENCY}\s*{_NUMBER}(?:\s*/-)?"),
    re.compile(rf"(?:{_AT_MOST}\s*)?\b{_NUMBER}\s*(?:/-|{_CURRENCY}|or less\b|max\b|se kam\b|ke andar\b|tak\b)"),
    re.compile(rf"{_AT_MOST}\s*{_NUMBER}"),
)
# Nothing on any menu costs less, so "about 2 dosas" is a number of dosas.
_LOWEST_PRICE = 20
_NOT_SPICY = re.compile(
    rf"\b((?:not|non|no|without|zero|avoid)[\s-]+(?:any )?{_SPICY})\b|\b({_SPICY}\s+(?:nahi+n?|mat|na))\b"
)
_LESS_SPICY = re.compile(rf"\b((?:not (?:too|very|so|that|much)(?: much)?|less|low|kam|medium)[\s-]+{_SPICY})\b")
_SORTS: dict[Literal["price", "eta", "rating"], str] = {
    "price": r"\b(cheap(?:est|er)?|budget|affordable|inexpensive|sast[aei])\b",
    "eta": r"\b(fast(?:est|er)?|quick(?:ly|est|er)?|soon|jaldi)\b",
    "rating": r"\b((?:top|best|highest|high|well)[\s-]rated)\b",
}
_SEPARATOR = re.compile(r"\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+", re.ASCII)


@dataclass
class ParsedQuery:
    words: list[str] = field(default_factory=list)
    # The same words before synonyms. Why: "Sweet Corner 85" is a name, not a wish for dessert.
    typed: list[str] = field(default_factory=list, compare=False)
    avoid: list[str] = field(default_factory=list)
    veg_only: bool = False
    jain: bool = False
    nonveg_only: bool = False
    min_spice: int | None = None
    max_spice: int | None = None
    max_price: int | None = None
    max_eta: int | None = None
    sort: Literal["price", "eta", "rating"] | None = None


def parse_query(query: str | None) -> ParsedQuery:
    """Takes the limits and wishes out of a phrase, one kind after the other. What is left are the words to match.

    "spicy dosa under 300 without peanuts": from spice level 3, at most ₹300, no peanut, and the word "dosa".
    """
    parsed = ParsedQuery()
    text = f" {(query or '').lower()} "

    def take(pattern: str | re.Pattern[str], use: Callable[[str], None]) -> None:
        """Hands every match to `use`, and cuts it out of the text."""
        nonlocal text

        def replace(match: re.Match[str]) -> str:
            use(next(group for group in match.groups() if group))
            return " "

        text = re.sub(pattern, replace, text, flags=re.ASCII if isinstance(pattern, str) else 0)

    def avoid(names: str) -> None:
        parsed.avoid += normalise_allergens(w for w in _SEPARATOR.split(names) if w not in _FILLER)

    def minutes(number: str) -> None:
        parsed.max_eta = int(number)

    def hours(number: str) -> None:
        parsed.max_eta = int(60 * (_HOUR_WORDS.get(number) or float(number)))

    def price(amount: str) -> None:
        number = int(amount.strip("k").replace(",", "")) * (1000 if amount.endswith("k") else 1)
        if number >= _LOWEST_PRICE:
            parsed.max_price = number

    def ignore(_: str) -> None:
        pass

    def nonveg(_: str) -> None:
        parsed.nonveg_only = True

    def spicy(_: str) -> None:
        parsed.min_spice = 3

    def mild(_: str) -> None:
        parsed.max_spice = 1

    def less_spicy(_: str) -> None:
        parsed.max_spice = 2

    # Limits come first: "no more than 300" and "no spice" are not allergies.
    take(_MINUTES, minutes)
    take(_HOURS, hours)
    take(_IGNORED, ignore)
    for pattern in _PRICES:
        take(pattern, price)
    take(_LESS_SPICY, less_spicy)
    take(_NOT_SPICY, mild)
    take(_AVOID, avoid)
    take(r"\b([a-z]+)[\s-]free\b", avoid)
    take(r"\b(non[\s-]?veg[a-z]*)\b", nonveg)
    parsed.veg_only = re.search(r"\bveg(etarian)?\b", text) is not None
    parsed.jain = re.search(r"(?<!not )(?<!non[ -])\bjain\b", text) is not None
    for order, words_for_it in _SORTS.items():
        if re.search(words_for_it, text):
            parsed.sort = order
            text = re.sub(words_for_it, " ", text)
    take(r"\b(spicy|hot|teekha)\b", spicy)
    take(r"\b(mild)\b", mild)

    words = (singular(word) for word in re.split(r"[^a-z0-9]+", text) if word)
    parsed.typed = [word for word in words if word not in _FILLER]
    parsed.words = with_synonyms(parsed.typed)
    return parsed


def with_synonyms(words: Sequence[str]) -> list[str]:
    return [_SYNONYMS.get(word, word) for word in words]


def without_name(words: Sequence[str], name: str) -> list[str] | None:
    """The words left once a restaurant's full name is taken out, or None if it is not all there."""
    left = list(words)
    for part in re.split(r"[^a-z0-9]+", name.lower()):
        if singular(part) not in left:
            return None
        left.remove(singular(part))
    return left


def matches_words(words: Sequence[str], text: str) -> bool:
    """True if every word starts some word of the text. "biryani" matches "Biryanis", not "ice" in "Rice"."""
    parts = [part for part in re.split(r"[^a-z0-9]+", text.lower()) if part]

    def found(word: str) -> bool:
        if word.isdigit():
            return word in parts
        return any(part.startswith(word) or singular(part) == word for part in parts)

    return all(found(word) for word in words)


def menu_words(texts: Iterable[str]) -> list[str]:
    """Every word long enough to be recognised from a wrong spelling, in a fixed order."""
    return sorted({singular(part) for text in texts for part in re.split(r"[^a-z]+", text.lower()) if len(part) > 3})


def closest_word(word: str, known: Sequence[str]) -> str | None:
    """The word on a menu that this one was probably meant to be: "dosha" is "dosa". None if nothing is close."""
    return next(iter(get_close_matches(word, known, n=1, cutoff=0.8)), None) if len(word) > 3 else None
