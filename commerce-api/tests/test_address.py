"""A home address in the parts that delivery apps ask for (M1)."""

import pytest

PARTS = {"flat": "4B, Lotus Heights", "area": "12 Mount Road", "landmark": "Opposite the SBI bank"}
LINE = "4B, Lotus Heights, 12 Mount Road, Opposite the SBI bank"
HOME = {"lat": 12.9352, "lng": 77.6245}


def test_an_order_goes_to_the_flat_the_street_and_the_landmark(signed_up):
    client = signed_up(address=None, address_parts=PARTS, home=HOME)
    me = client.get("/api/profile").json()
    assert (me["address"], me["address_parts"], me["home"]) == (LINE, PARTS, HOME)
    assert me["home_is_pinned"]
    client.post("/api/cart/items", json={"dish_id": "D0001"})
    assert client.post("/api/orders/preview").json()["delivery_address"] == LINE


def test_a_landmark_is_optional_and_a_door_is_not(signed_up):
    client = signed_up()
    saved = client.patch("/api/profile", json={"address_parts": {"flat": "7", "area": "FC Road"}}).json()
    assert saved["address"] == "7, FC Road" and saved["address_parts"]["landmark"] is None
    for wrong in ({"area": "FC Road"}, {"flat": "  ", "area": "FC Road"}, None):
        assert client.patch("/api/profile", json={"address_parts": wrong}).status_code == 400
    assert client.get("/api/profile").json() == saved


@pytest.mark.parametrize("change", [{"address": "221B Baker Street"}, {"city": "Pune"}])
def test_old_parts_never_describe_a_new_address(signed_up, change):
    client = signed_up(address_parts=PARTS)
    after = client.patch("/api/profile", json=change).json()
    assert after["address_parts"] is None and "Mount Road" not in after["address"]


def test_a_new_address_after_the_preview_cancels_the_yes(signed_up):
    client = signed_up(address_parts=PARTS)
    client.post("/api/cart/items", json={"dish_id": "D0001"})
    shown = client.post("/api/orders/preview").json()
    client.patch("/api/profile", json={"address_parts": PARTS | {"flat": "5C"}})
    refused = client.post("/api/orders", json={"confirmation_id": shown["confirmation_id"]})
    assert refused.json()["error"]["code"] == "CART_CHANGED"


def test_signing_up_needs_an_address_and_a_pin_in_the_city(new_client):
    form = {"email": "door@x.test", "password": "long enough here", "name": "A", "diet": "veg", "city": "Pune"}
    assert new_client().post("/api/auth/signup", json=form).status_code == 400
    far = new_client().post("/api/auth/signup", json=form | {"address_parts": PARTS, "home": HOME})
    assert far.status_code == 400 and "Pune" in far.json()["error"]["message"]
