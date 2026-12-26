"""What time it is for the user, and what the weather is like (bonus: suggestions).

Why this may fail quietly: weather only makes a suggestion nicer. If the service is slow
or down, suggestions use the time of day alone, and nothing else in the API notices.
"""

import json
import logging
from datetime import UTC, datetime, time, timedelta, timezone
from time import monotonic
from typing import Any
from urllib.parse import urlencode
from urllib.request import urlopen

from app.domain.profile import CITIES
from app.schemas import PartOfDay, Sky, Weather
from app.settings import get_settings

INDIA = timezone(timedelta(hours=5, minutes=30))
"""One zone for all six cities. Fixed, because India has no summer time and Windows has no zone files."""

_URL = "https://api.open-meteo.com/v1/forecast"
_TIMEOUT_SECONDS = 1.5
_KEEP_SECONDS = 15 * 60
_KEEP_FAILURE_SECONDS = 60
_known: dict[str, tuple[float, Weather | None]] = {}

HOT_FROM, COLD_UP_TO = 32, 18


def kitchen_time(now: datetime) -> time | None:
    """The time that opening hours are compared with. None: hours are switched off and do not count."""
    return now.astimezone(INDIA).time() if get_settings().opening_hours else None


def part_of_day(now: datetime) -> PartOfDay:
    hour = now.astimezone(INDIA).hour
    if 6 <= hour < 11:
        return "breakfast"
    if 11 <= hour < 16:
        return "lunch"
    if 16 <= hour < 19:
        return "tea time"
    if 19 <= hour < 23:
        return "dinner"
    return "late night"


def describe_weather(current: dict[str, Any]) -> Weather:
    degrees, code = float(current["temperature_2m"]), int(current["weather_code"])
    sky: Sky = "mild"
    # WMO codes: 51 to 67 drizzle and rain, 80 to 82 showers, 95 and above thunderstorms.
    if float(current["precipitation"]) > 0 or 51 <= code <= 67 or 80 <= code <= 82 or code >= 95:
        sky = "rain"
    elif degrees >= HOT_FROM:
        sky = "hot"
    elif degrees <= COLD_UP_TO:
        sky = "cold"
    return Weather(sky=sky, temperature_c=round(degrees))


def _ask(city: str) -> dict[str, Any]:
    # Privacy: only the middle of the city is sent, never the user's address or name.
    lat, lng = CITIES[city]
    query = urlencode({"latitude": lat, "longitude": lng, "current": "temperature_2m,precipitation,weather_code"})
    with urlopen(f"{_URL}?{query}", timeout=_TIMEOUT_SECONDS) as answer:
        current: dict[str, Any] = json.load(answer)["current"]
        return current


def weather_in(city: str) -> Weather | None:
    if not get_settings().weather:
        return None
    if (kept := _known.get(city)) and kept[0] > monotonic():
        return kept[1]
    try:
        found, keep = describe_weather(_ask(city)), _KEEP_SECONDS
    except (OSError, ValueError, KeyError, TypeError) as error:
        logging.getLogger(__name__).warning("No weather for %s: %s", city, error)
        # A failure is remembered for a minute, so a service that is down cannot slow every request.
        found, keep = None, _KEEP_FAILURE_SECONDS
    _known[city] = (monotonic() + keep, found)
    return found


def local_time(now: datetime) -> str:
    return (now if now.tzinfo else now.replace(tzinfo=UTC)).astimezone(INDIA).strftime("%H:%M")
