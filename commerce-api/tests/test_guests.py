"""Visitors: they choose first and sign up when they order (M1, M3, M5)."""

from uuid import uuid4

import pytest

from app.domain.query import stated_diet
from tests.conftest import DISHES, PASSWORD, RESTAURANTS, find_dish

FORM = {
    "password": PASSWORD,
    "name": "Asha",
    "diet": "nonveg",
    "city": "Bengaluru",
    "address_parts": {"flat": "4B", "area": "12 MG Road"},
}
VEG = find_dish(
    lambda d, r: r["is_open"] and r["city"] == "Bengaluru" and d["veg_type"] == "veg" and not d["allergens"]
)
MEAT = find_dish(lambda d, r: r["is_open"] and r["city"] == "Bengaluru" and d["veg_type"] == "nonveg")


@pytest.fixture
def visitor(new_client):
    def make(city="Bengaluru"):
        client = new_client()
        assert client.post("/api/auth/guest", json={"city": city}).status_code == 201
        return client

    return make


def say(client, text, conversation=None):
    message = {"conversation_id": conversation or str(uuid4()), "text": text}
    assert client.post("/api/chat/messages", json=message).status_code == 200


def code(answer):
    return answer.json()["error"]["code"]


def test_a_visitor_can_choose_but_not_order(visitor):
    client = visitor()
    assert client.get("/api/profile").json()["is_guest"]
    assert code(client.post("/api/orders/preview")) == "CART_EMPTY"
    assert client.post("/api/cart/items", json={"dish_id": VEG}).status_code == 200
    refused = client.post("/api/orders/preview")
    assert refused.status_code == 422 and code(refused) == "ACCOUNT_NEEDED"
    assert "confirmation_id" not in refused.text
    assert code(client.post("/api/orders", json={"confirmation_id": "cnf_made_up"})) == "CONFIRMATION_INVALID"
    assert code(client.post("/api/tokens")) == "ACCOUNT_NEEDED"


def test_an_eval_user_has_no_email_either_and_can_order(new_client):
    client = new_client()
    token = client.post("/api/eval/token", json={"diet": "veg", "city": "Bengaluru"}).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    client.post("/api/cart/items", json={"dish_id": VEG})
    assert client.post("/api/orders/preview").json()["confirmation_id"]


def test_signing_up_keeps_the_cart_and_the_chat_and_then_the_order_works(visitor, new_client):
    client = visitor()
    old_session = client.cookies["twiggy_session"]
    say(client, "something light")
    client.post("/api/cart/items", json={"dish_id": VEG, "quantity": 2})
    assert client.post("/api/auth/signup", json=FORM | {"email": "guest1@x.test"}).status_code == 201
    me = client.get("/api/profile").json()
    assert (me["is_guest"], me["name"], me["email"], me["address"]) == (
        False,
        "Asha",
        "guest1@x.test",
        "4B, 12 MG Road",
    )
    assert client.get("/api/chat").json()["messages"][0]["parts"][0]["text"] == "something light"
    preview = client.post("/api/orders/preview").json()
    assert [(item["dish_id"], item["quantity"]) for item in preview["items"]] == [(VEG, 2)]
    assert client.post("/api/orders", json={"confirmation_id": preview["confirmation_id"]}).json()["status"] == "placed"
    assert client.get("/api/audit").json()["intact"]
    # The session from before the password no longer opens anything.
    stranger = new_client()
    stranger.cookies.set("twiggy_session", old_session)
    assert stranger.get("/api/profile").status_code == 401
    login = {"email": "guest1@x.test", "password": PASSWORD}
    assert new_client().post("/api/auth/login", json=login).status_code == 200


def test_the_diet_and_allergies_of_the_form_are_checked_against_the_cart(visitor):
    client = visitor()
    client.post("/api/cart/items", json={"dish_id": MEAT})
    client.post("/api/auth/signup", json=FORM | {"email": "guest2@x.test", "diet": "veg"})
    assert code(client.post("/api/orders/preview")) == "DIET"


def test_a_taken_email_changes_nothing(visitor, signed_up):
    taken = signed_up().email
    client = visitor()
    client.post("/api/cart/items", json={"dish_id": VEG})
    assert code(client.post("/api/auth/signup", json=FORM | {"email": taken})) == "EMAIL_TAKEN"
    assert client.get("/api/profile").json()["is_guest"]
    assert client.get("/api/cart").json()["items"]


def test_logging_in_brings_the_cart_the_chat_and_the_allergies(visitor, signed_up):
    email = signed_up().email
    client = visitor()
    say(client, "I am allergic to soy")
    client.post("/api/cart/items", json={"dish_id": VEG})
    answer = client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert answer.json() == {"ok": True, "cart_kept": True}
    cart = client.get("/api/cart").json()
    assert [item["dish_id"] for item in cart["items"]] == [VEG]
    assert set(cart["avoiding_allergens"]) == {"peanut", "soy"}
    assert client.get("/api/chat").json()["messages"]
    assert client.post("/api/orders/preview").status_code == 200
    assert client.get("/api/audit").json()["intact"]


def test_logging_in_never_throws_away_the_accounts_own_cart(visitor, signed_up):
    account = signed_up()
    mine = next(
        d["id"]
        for d in DISHES.values()
        if d["id"] != VEG
        and d["veg_type"] == "veg"
        and not d["allergens"]
        and RESTAURANTS[d["restaurant_id"]]["city"] == "Bengaluru"
        and RESTAURANTS[d["restaurant_id"]]["is_open"]
    )
    account.post("/api/cart/items", json={"dish_id": mine})
    client = visitor()
    client.post("/api/cart/items", json={"dish_id": VEG})
    answer = client.post("/api/auth/login", json={"email": account.email, "password": PASSWORD})
    assert answer.json()["cart_kept"] is False
    assert [item["dish_id"] for item in client.get("/api/cart").json()["items"]] == [mine]


def test_a_second_visit_keeps_the_first_session(visitor):
    client = visitor()
    client.post("/api/cart/items", json={"dish_id": VEG})
    client.post("/api/auth/guest", json={"city": "Pune"})
    assert client.get("/api/cart").json()["items"]


def test_what_a_visitor_says_about_their_diet_counts_at_once(visitor, signed_up):
    client = visitor()
    say(client, "We are Jain, dinner for two")
    assert client.get("/api/profile").json()["diet"] == "jain"
    assert code(client.post("/api/cart/items", json={"dish_id": MEAT})) == "DIET"
    account = signed_up()
    say(account, "I'm non-veg")
    assert account.get("/api/profile").json()["diet"] == "veg"


@pytest.mark.parametrize(
    ("message", "diet"),
    [
        ("I'm veg", "veg"),
        ("i\u2019m a strict vegetarian", "veg"),
        ("I only eat veg", "veg"),
        ("we are all eggetarians", "eggetarian"),
        ("I am non vegetarian", "nonveg"),
        ("main pure veg hoon", "veg"),
        ("veg biryani", None),
        ("I am not veg", None),
        ("a jain thali", None),
    ],
)
def test_stated_diet(message, diet):
    assert stated_diet(message) == diet


def test_visits_are_limited(new_client):
    client = new_client()
    statuses = []
    for _ in range(6):
        client.cookies.clear()
        statuses.append(client.post("/api/auth/guest", json={"city": "Pune"}).status_code)
    assert statuses == [201] * 5 + [429]
