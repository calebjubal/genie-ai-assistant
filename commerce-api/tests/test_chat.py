"""Genie's conversations: private to one user, and allergies in them always count."""

from dataclasses import replace
from uuid import uuid4

import pytest

from app.domain.cart import add_to_cart, clear_cart, view_cart
from app.domain.chat import latest_conversation, save_message, save_reply
from app.domain.checkout import place_order, preview_order
from app.domain.query import mentioned_allergies
from app.domain.result import Code
from app.schemas import AddItemInput, ChatInput, ChatReply, PreviewInput
from tests.conftest import SECRET, code, data

PLAIN, PEANUT = "D0001", "D0010"  # both from R001 in Bengaluru


def say(ctx, text, conversation_id=None):
    return save_message(ctx, ChatInput(conversation_id=conversation_id or uuid4(), text=text))


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("I'm allergic to peanuts, get me paneer", ["peanut"]),
        ("I\u2019m allergic to tree nuts", ["tree_nut"]),
        ("allergic to shellfish, dairy and eggs", ["dairy", "egg", "shellfish"]),
        ("my friend is allergic to sesame", ["sesame"]),
        ("peanut and soy allergy here", ["peanut", "soy"]),
        ("mujhe moongphali se allergy hai", ["peanut"]),
        # LiveKit once wrote "jhinga" for "prawn".
        ("I am allergic to jhinga", ["shellfish"]),
        ("mujhe doodh se allergy hai", ["dairy"]),
        # LiveKit writes some Hindi in Hindi letters, and people type them.
        ("मुझे moongphali से एलर्जी है। कुछ तीखा दिखाओ।", ["peanut"]),
        ("मुझे मूँगफली और दूध से एलर्जी है", ["dairy", "peanut"]),
        ("मुझे एलर्जी है झींगा से", ["shellfish"]),
        ("मसाला डोसा बिना अंडे के", ["egg"]),
        ("एक पनीर टिक्का चाहिए", []),
        ("Mujhe mungfali se allergy hai.", ["peanut"]),
        ("lactose intolerant", ["dairy"]),
        ("I can't eat eggs", ["egg"]),
        ("spicy dosa under 300, no peanuts", ["peanut"]),
        ("something nut-free", ["peanut", "tree_nut"]),
        # The second word of a name must not hide what comes after it.
        ("allergic to dairy products and nuts", ["dairy", "peanut", "tree_nut"]),
        ("I'm allergic to cashew nuts, prawns and egg whites", ["egg", "shellfish", "tree_nut"]),
        ("allergic to shell fish", ["shellfish"]),
        ("allergic to peanut butter and eggs", ["egg", "peanut"]),
        ("no dairy products or nuts please", ["dairy", "peanut", "tree_nut"]),
        # A wish about one dish, or no allergy at all.
        ("no paneer today", []),
        ("no, butter chicken please", []),
        ("I'm not allergic to nuts", []),
        ("I have no nut allergy", []),
        ("no eggplant", []),
    ],
)
def test_allergies_are_read_from_a_message(text, expected):
    assert mentioned_allergies(text) == expected


def test_an_allergy_in_chat_blocks_the_dish_even_if_the_model_forgets_it(new_user):
    ctx = new_user()
    assert say(ctx, "I'm allergic to peanuts").noted_allergens == ["peanut"]
    # The model "forgot": no avoid_allergens here.
    assert code(add_to_cart(ctx, AddItemInput(dish_id=PEANUT))) == Code.ALLERGEN


def test_an_allergy_mentioned_after_the_preview_stops_the_order(new_user):
    ctx = new_user()
    data(add_to_cart(ctx, AddItemInput(dish_id=PEANUT)))
    preview = data(preview_order(ctx, PreviewInput()))
    say(ctx, "yes, but I'm allergic to peanuts")
    refused = place_order(ctx, preview.confirmation_id)
    assert code(refused) in (Code.CART_CHANGED, Code.ALLERGEN)
    assert code(preview_order(ctx, PreviewInput())) == Code.ALLERGEN


def test_an_allergy_in_a_chat_outlives_the_order_and_an_emptied_cart(new_user):
    """It is a fact about a person and not about one cart. Forgetting it sold them the next peanut dish."""
    ctx, chat = replace(new_user(), via="genie"), uuid4()
    say(ctx, "I'm allergic to peanuts", chat)
    data(add_to_cart(ctx, AddItemInput(dish_id=PLAIN)))
    data(place_order(ctx, data(preview_order(ctx, PreviewInput())).confirmation_id))
    assert code(add_to_cart(ctx, AddItemInput(dish_id=PEANUT))) == Code.ALLERGEN
    # The page's own button, too.
    assert clear_cart(replace(ctx, via="web")).avoiding_allergens == ["peanut"]
    say(ctx, "something else then", chat)
    assert code(add_to_cart(ctx, AddItemInput(dish_id=PEANUT))) == Code.ALLERGEN


def test_a_new_chat_starts_without_the_last_ones_allergies_once_the_cart_is_empty(new_user):
    ctx = replace(new_user(), via="genie")
    say(ctx, "my guest is allergic to peanuts")
    data(add_to_cart(ctx, AddItemInput(dish_id=PLAIN)))
    say(ctx, "hello")
    # That cart may still be the guest's.
    assert view_cart(ctx).avoiding_allergens == ["peanut"]
    clear_cart(ctx)
    say(ctx, "hello again")
    assert view_cart(ctx).avoiding_allergens == []
    assert say(ctx, "no dairy, please").noted_allergens == ["dairy"]


def test_an_outside_assistants_allergies_last_until_the_order(new_user):
    """Its chat is unknown to us, so nothing would ever end them. The tool tells it to pass them again."""
    ctx = new_user()
    data(add_to_cart(ctx, AddItemInput(dish_id=PLAIN, avoid_allergens=["cashew nuts"])))
    assert view_cart(ctx).avoiding_allergens == ["tree_nut"]
    data(place_order(ctx, data(preview_order(ctx, PreviewInput())).confirmation_id))
    assert view_cart(ctx).avoiding_allergens == []


def test_a_message_without_an_allergy_keeps_the_confirmation_valid(new_user):
    ctx = new_user()
    data(add_to_cart(ctx, AddItemInput(dish_id=PLAIN)))
    preview = data(preview_order(ctx, PreviewInput()))
    say(ctx, "yes, place the order")
    assert data(place_order(ctx, preview.confirmation_id)).status == "placed"


def test_an_allergy_already_in_the_profile_changes_nothing(new_user):
    ctx = new_user(allergens=["peanut"])
    assert say(ctx, "no peanuts").noted_allergens == []
    assert view_cart(ctx).avoiding_allergens == ["peanut"]


@pytest.mark.parametrize(
    ("words", "unclear"),
    [
        ("Police se allergy hai. Kuch teekha dikhao.", True),  # "Moongphali", as speech recognition once heard it
        ("मुझे पुलिस से एलर्जी है", True),
        ("मुझे मूंगफली से एलर्जी है", False),
        ("मुझे कोई एलर्जी नहीं है", False),
        ("I'm allergic, show me something spicy", True),
        ("I have an allergy", True),
        ("Mujhe moongphali se allergy hai", False),
        ("I'm allergic to kiwi", False),  # Not tracked, but clear. Dishes with that name are still avoided
        ("mujhe kisi cheez se allergy nahi hai", False),
        ("I'm not allergic to anything", False),
        ("what are my allergies?", False),
        ("something allergy friendly", False),
        ("a masala dosa", False),
    ],
)
def test_an_allergy_without_a_food_is_reported(new_user, words, unclear):
    assert say(new_user(), words).unclear_allergy is unclear


def test_history_is_in_order_and_belongs_to_one_user(new_user):
    asha, naveen, chat = new_user(), new_user(), uuid4()
    say(asha, "hello", chat)
    save_reply(asha, ChatReply(conversation_id=chat, model="google/x", parts=[{"type": "text", "text": "hi"}]))
    history = say(asha, "a dosa", chat).history
    assert [(m.role, m.model, m.parts[0]["text"]) for m in history] == [
        ("user", None, "hello"),
        ("assistant", "google/x", "hi"),
    ]
    # Knowing the id does not help.
    assert say(naveen, "hello", chat).history == []
    assert [m.parts[0]["text"] for m in latest_conversation(naveen).messages] == ["hello"]
    assert len(latest_conversation(asha).messages) == 3


class TestOverHttp:
    def test_an_outside_assistant_cannot_read_or_write_the_chat(self, assistant):
        _, bot = assistant
        message = {"conversation_id": str(uuid4()), "text": "hi"}
        reply = {"conversation_id": str(uuid4()), "model": None, "parts": []}
        assert bot.get("/api/chat").status_code == 401
        assert bot.post("/api/chat/messages", json=message).status_code == 401
        assert bot.post("/api/chat/replies", json=reply).status_code == 401

    def test_genie_can_order_with_the_login_but_not_change_the_profile(self, signed_up, new_client, settings):
        settings(PROXY_SECRET=SECRET)
        browser, genie = signed_up(), new_client()
        genie.cookies.set("twiggy_session", browser.cookies["twiggy_session"])
        genie.headers.update({"x-twiggy-channel": "genie", "x-twiggy-proxy-secret": SECRET})
        assert genie.post("/api/cart/items", json={"dish_id": PLAIN}).status_code == 200
        assert genie.get("/api/chat").status_code == 200
        assert browser.get("/api/audit").json()["entries"][0]["via"] == "genie"
        assert genie.patch("/api/profile", json={"allergens": []}).status_code == 401
        assert genie.post("/api/tokens").status_code == 401
        browser.post("/api/auth/logout")
        assert genie.get("/api/cart").status_code == 401

    def test_messages_are_limited_per_user(self, signed_up):
        browser, message = signed_up(), {"conversation_id": str(uuid4()), "text": "hi"}
        answers = [browser.post("/api/chat/messages", json=message).status_code for _ in range(21)]
        assert answers == [200] * 20 + [429]
