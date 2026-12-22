"""Delivery time: prep time plus straight-line distance at a fixed speed."""

from collections.abc import Iterable
from math import asin, ceil, cos, radians, sin, sqrt
from typing import Protocol

EARTH_KM = 6371
SPEED_KMH = 25
"""Why 25 km/h: a fair city average for a scooter. See ARCHITECTURE.md, "Trade-offs"."""


class Place(Protocol):
    @property
    def lat(self) -> float: ...
    @property
    def lng(self) -> float: ...


def distance_km(a: Place, b: Place) -> float:
    h = (
        sin(radians(b.lat - a.lat) / 2) ** 2
        + cos(radians(a.lat)) * cos(radians(b.lat)) * sin(radians(b.lng - a.lng) / 2) ** 2
    )
    return 2 * EARTH_KM * asin(sqrt(h))


def travel_minutes(start: Place, end: Place) -> int:
    """Rounded up, so a promise of 30 minutes is never really 30.4."""
    return ceil(distance_km(start, end) / SPEED_KMH * 60)


def order_eta(prep_minutes: Iterable[int], travel: int) -> int:
    """Dishes cook at the same time, so an order waits only for the slowest one."""
    return max(prep_minutes, default=0) + travel
