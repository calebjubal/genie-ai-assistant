"""The simulated rider and the home pin (G3, M1). The five statuses and the ETA rule (M2) must not change."""

import pytest

from app.domain.eta import distance_km
from app.domain.profile import CITIES
from app.schemas import Point

HOME = {"lat": 12.935, "lng": 77.62}


def order(client):
    assert client.post("/api/cart/items", json={"dish_id": "D0001"}).status_code == 200
    shown = client.post("/api/orders/preview").json()
    return client.post("/api/orders", json={"confirmation_id": shown["confirmation_id"]}).json()["order"]


def trip(client, order_id):
    return client.get(f"/api/orders/{order_id}/trip")


def test_the_rider_fetches_the_food_and_then_brings_it(signed_up):
    client = signed_up()
    placed = order(client)
    found = trip(client, placed["order_id"]).json()
    moments = [found[name] for name in ("assigned_at", "picks_up_at", "delivers_at")]
    assert moments == sorted(moments) and len(set(moments)) == 3
    # The rider must not make anyone late: the ride home is prep to ETA, as M2 says.
    assert found["travel_minutes"] + 10 == placed["eta_minutes"]  # D0001 takes 10 minutes to prepare
    start, restaurant = Point(**found["rider_starts"]), Point(**found["restaurant"])
    assert 0.9 < distance_km(start, restaurant) < 2.1


def test_the_same_order_always_has_the_same_rider(signed_up):
    client = signed_up()
    first, second = order(client)["order_id"], order(client)["order_id"]
    assert trip(client, first).json()["rider_starts"] == trip(client, first).json()["rider_starts"]
    assert trip(client, first).json()["rider_starts"] != trip(client, second).json()["rider_starts"]


def test_nobody_else_can_see_where_an_order_goes(signed_up, new_client):
    client = signed_up()
    order_id = order(client)["order_id"]
    assert trip(signed_up(), order_id).status_code == 404
    assert trip(new_client(), order_id).status_code == 401


def test_a_pin_changes_delivery_times_but_not_an_order_on_its_way(signed_up):
    client = signed_up()
    before = client.get("/api/profile").json()
    assert not before["home_is_pinned"] and before["home"]["lat"] == CITIES[before["city"]][0]
    old = order(client)["order_id"]
    after = client.patch("/api/profile", json={"home": HOME}).json()
    assert after["home"] == HOME and after["home_is_pinned"]
    assert trip(client, old).json()["home"] == before["home"]
    new = trip(client, order(client)["order_id"]).json()
    assert new["home"] == HOME
    assert new["travel_minutes"] != trip(client, old).json()["travel_minutes"]


def test_moving_the_pin_after_the_preview_cancels_the_yes(signed_up):
    client = signed_up()
    client.post("/api/cart/items", json={"dish_id": "D0001"})
    shown = client.post("/api/orders/preview").json()
    client.patch("/api/profile", json={"home": HOME})
    refused = client.post("/api/orders", json={"confirmation_id": shown["confirmation_id"]})
    assert refused.json()["error"]["code"] == "CART_CHANGED"


def test_a_pin_must_be_near_the_city_and_goes_when_the_city_changes(signed_up):
    client = signed_up()
    far = client.patch("/api/profile", json={"home": {"lat": 19.06, "lng": 72.88}})
    assert far.status_code == 400 and "Bengaluru" in far.json()["error"]["message"]
    client.patch("/api/profile", json={"home": HOME})
    moved = client.patch("/api/profile", json={"city": "Mumbai"}).json()
    assert not moved["home_is_pinned"] and moved["home"]["lat"] == CITIES["Mumbai"][0]


@pytest.mark.parametrize("dish_id", [" D0001", "D0001\n"])
def test_a_space_around_an_id_is_ignored(signed_up, dish_id):
    assert signed_up().post("/api/cart/items", json={"dish_id": dish_id}).status_code == 200


def test_an_assistant_cannot_move_the_pin(assistant):
    _, helper = assistant
    assert helper.patch("/api/profile", json={"home": HOME}).status_code == 401
