import json
from itertools import count

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db.models import AccessToken, User
from app.db.session import get_sessions
from app.domain.result import Refusal
from app.domain.users import create_user, log_in
from app.main import app
from app.schemas import EvalProfile
from app.settings import get_settings
from tests.conftest import code

PASSWORD = "correct horse battery"
PROFILE = {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}
SECRET = "s" * 32
_addresses = count(1)


@pytest.fixture
def settings(monkeypatch):
    def change(**values):
        for name, value in values.items():
            monkeypatch.setenv(name, value)
        get_settings.cache_clear()

    yield change
    monkeypatch.undo()
    get_settings.cache_clear()


@pytest.fixture
def new_client(sessions, monkeypatch):
    """Every client has its own address, so rate limits do not mix."""
    monkeypatch.setitem(app.dependency_overrides, get_sessions, lambda: sessions)
    return lambda: TestClient(
        app, base_url="http://localhost:8000", headers={"x-real-ip": f"10.0.0.{next(_addresses)}"}
    )


@pytest.fixture
def signed_up(new_client):
    def make(**changes):
        client = new_client()
        email = f"user{next(_addresses)}@x.test"
        form = PROFILE | {"allergens": ["peanuts"], "email": email, "password": PASSWORD, "name": "Asha"}
        answer = client.post("/api/auth/signup", json=form | {"address": "1 MG Road"} | changes)
        assert answer.status_code == 201, answer.text
        client.email = email
        return client

    return make


@pytest.fixture
def assistant(signed_up, new_client):
    """Returns a logged-in browser and an assistant connected to the same account."""
    browser, helper = signed_up(), new_client()
    helper.headers["Authorization"] = f"Bearer {browser.post('/api/tokens').json()['token']}"
    return browser, helper


class TestEvalToken:
    """The test contract from the brief."""

    def test_returns_only_a_token_for_a_new_user_each_time(self, new_client):
        client = new_client()
        first, second = (client.post("/api/eval/token", json=PROFILE) for _ in range(2))
        assert first.status_code == 200
        assert list(first.json()) == ["token"]
        assert first.json() != second.json()
        me = client.get("/api/profile", headers={"Authorization": f"Bearer {first.json()['token']}"}).json()
        assert {name: me[name] for name in PROFILE} == PROFILE

    @pytest.mark.parametrize("diet", ["veg", "jain", "eggetarian", "nonveg"])
    def test_accepts_every_diet(self, new_client, diet):
        assert new_client().post("/api/eval/token", json=PROFILE | {"diet": diet}).status_code == 200

    def test_rejects_a_bad_profile_and_limits_floods(self, new_client, settings):
        settings(EVAL_TOKENS_PER_MINUTE="5")
        client = new_client()
        # The clock may pass a full minute in between, so send enough for two windows.
        statuses = [client.post("/api/eval/token", json=PROFILE).status_code for _ in range(12)]
        assert statuses[:5] == [200] * 5 and 429 in statuses
        bad = new_client().post("/api/eval/token", json={"diet": "keto", "city": "Pune"})
        assert (bad.status_code, bad.json()["error"]["code"]) == (400, "INVALID_INPUT")


class TestAccounts:
    def test_sign_up_log_out_and_log_in(self, signed_up, new_client):
        client = signed_up()
        me = client.get("/api/profile").json()
        assert (me["allergens"], me["address"]) == (["peanut"], "1 MG Road")
        stolen = client.cookies["twiggy_session"]
        client.post("/api/auth/logout")
        assert client.get("/api/profile").status_code == 401
        assert new_client().get("/api/profile", cookies={"twiggy_session": stolen}).status_code == 401
        email = client.email.upper()
        assert client.post("/api/auth/login", json={"email": email, "password": PASSWORD}).status_code == 200
        assert client.get("/api/profile").status_code == 200
        assert client.post("/api/auth/login", json={"email": email, "password": "wrong"}).status_code == 401

    def test_an_email_has_one_account(self, signed_up, new_client):
        form = PROFILE | {"email": signed_up().email, "password": PASSWORD, "name": "Eve", "address": "2 MG Road"}
        assert new_client().post("/api/auth/signup", json=form).status_code == 409

    def test_no_password_or_token_is_stored_in_readable_form(self, signed_up, sessions):
        client = signed_up()
        with sessions() as db:
            stored = [*db.scalars(select(User.password_hash)), *db.scalars(select(AccessToken.token_hash))]
        assert PASSWORD not in str(stored) and client.cookies["twiggy_session"] not in stored

    def test_a_rejected_password_is_not_repeated_in_the_error(self, new_client):
        answer = new_client().post("/api/auth/signup", json={"password": "short-one"})
        assert answer.status_code == 400 and "short-one" not in answer.text

    def test_guesses_against_one_account_are_stopped_from_any_address(self, new_client):
        guess = {"email": "victim@x.test", "password": "x"}
        statuses = [new_client().post("/api/auth/login", json=guess).status_code for _ in range(22)]
        assert statuses[:10] == [401] * 10 and 429 in statuses

    def test_a_user_without_a_password_cannot_be_logged_into(self, sessions):
        create_user(sessions, EvalProfile.model_validate(PROFILE), name="Eval user")
        assert isinstance(log_in(sessions, "", ""), Refusal)
        assert code(log_in(sessions, "nobody@x.test", "")) == "LOGIN_FAILED"

    def test_a_profile_changes_only_what_was_sent(self, signed_up):
        client = signed_up()
        me = client.get("/api/profile").json()
        assert client.patch("/api/profile", json={"budget": None}).json() == me | {"budget": None}
        moved = client.patch("/api/profile", json={"city": "pune"}).json()
        assert (moved["city"], moved["address"], moved["allergens"]) == ("Pune", "City centre, Pune", ["peanut"])
        assert client.patch("/api/profile", json={"allergens": None}).status_code == 400


class TestAssistantToken:
    def test_it_cannot_change_the_profile_create_tokens_or_act_as_a_login(self, assistant, new_client):
        browser, helper = assistant
        assert helper.get("/api/cart").status_code == 200
        assert helper.patch("/api/profile", json={"allergens": []}).status_code == 401
        assert helper.post("/api/tokens").status_code == 401
        token = helper.headers["Authorization"].removeprefix("Bearer ")
        assert new_client().get("/api/profile", cookies={"twiggy_session": token}).status_code == 401
        session = f"Bearer {browser.cookies['twiggy_session']}"
        assert new_client().get("/api/profile", headers={"Authorization": session}).status_code == 401

    def test_one_action_disconnects_it_and_keeps_the_user_logged_in(self, assistant):
        browser, helper = assistant
        assert browser.delete("/api/tokens").json() == {"revoked": 1}
        assert helper.get("/api/cart").status_code == 401
        assert browser.get("/api/cart").status_code == 200


class TestRequests:
    def test_no_login_and_a_bad_login_are_refused(self, new_client):
        assert new_client().get("/api/cart").status_code == 401
        for value in ("Bearer nope", "Bearer ", "nonsense"):
            assert new_client().get("/api/cart", headers={"Authorization": value}).status_code == 401

    def test_only_our_own_pages_can_use_the_cookie(self, signed_up):
        client = signed_up()

        def add_from(origin):
            return client.post("/api/cart/items", json={"dish_id": "D0001"}, headers={"origin": origin}).status_code

        assert add_from("https://evil.example") == 401
        assert add_from("null") == 401
        assert add_from("http://localhost:3000") == 200  # the web app
        assert add_from("http://localhost:8000") == 200  # the docs page
        logout = client.post("/api/auth/logout", headers={"origin": "https://evil.example"})
        assert logout.status_code == 401

    def test_refusals_have_a_code_and_phrases_become_filters(self, signed_up):
        client = signed_up()
        refused = client.post("/api/cart/items", json={"dish_id": "D0002"})
        assert (refused.status_code, refused.json()["error"]["code"]) == (422, "DIET")
        assert client.post("/api/cart/items", json={"dish_id": "D0001", "quantity": -1}).status_code == 400
        assert client.get("/api/nothing").json()["error"]["code"] == "NOT_FOUND"
        filters = {"query": "dosa", "max_price": 300, "veg_only": "true", "avoid_allergens": "milk,soy"}
        applied = client.get("/api/restaurants", params=filters).json()["applied"]
        assert (applied["max_price"], applied["veg_only"]) == (300, True)
        assert applied["avoiding_allergens"] == ["dairy", "peanut", "soy"]
        trail = client.get("/api/audit").json()
        assert trail["intact"]
        assert [(e["action"], e["outcome"], e["via"]) for e in trail["entries"]] == [("add_to_cart", "refused", "web")]

    def test_personal_answers_are_never_cached(self, signed_up):
        """The web app forwards them through a CDN."""
        client = signed_up()
        for path in ("/api/cart", "/api/profile", "/api/nothing"):
            assert "no-store" in client.get(path).headers["cache-control"]


class TestBehindTheWebApp:
    """The Next.js deployment passes on the visitor's address and the channel."""

    def test_the_headers_count_only_with_the_shared_secret(self, assistant, settings):
        settings(PROXY_SECRET=SECRET)
        _, helper = assistant
        for secret, via in ((SECRET, "mcp"), ("guess", "api"), ("", "api")):
            headers = {"x-twiggy-proxy-secret": secret, "x-twiggy-channel": "mcp"}
            helper.post("/api/orders", json={"confirmation_id": "x"}, headers=headers)
            assert helper.get("/api/audit").json()["entries"][-1]["via"] == via

    def test_a_faked_address_does_not_escape_the_rate_limit(self, new_client, settings):
        def statuses(secret):
            client = new_client()
            return {
                client.post(
                    "/api/eval/token",
                    json=PROFILE,
                    headers={"x-twiggy-client-ip": f"198.51.100.{n}-{secret}", "x-twiggy-proxy-secret": secret},
                ).status_code
                for n in range(8)
            }

        settings(PROXY_SECRET=SECRET, EVAL_TOKENS_PER_MINUTE="3")
        assert statuses(SECRET) == {200}
        assert 429 in statuses("guess")

    def test_without_a_secret_nothing_is_trusted(self, assistant):
        _, helper = assistant
        headers = {"x-twiggy-proxy-secret": "", "x-twiggy-channel": "mcp"}
        helper.post("/api/orders", json={"confirmation_id": "x"}, headers=headers)
        assert helper.get("/api/audit").json()["entries"][-1]["via"] == "api"


def test_live_status_sends_every_step_in_order_and_only_to_the_owner(signed_up, settings):
    settings(SIM_SECONDS_PER_MINUTE="0.05")
    client = signed_up()
    client.post("/api/cart/items", json={"dish_id": "D0001"})
    confirmation = client.post("/api/orders/preview").json()["confirmation_id"]
    order = client.post("/api/orders", json={"confirmation_id": confirmation}).json()["order"]
    path = f"/api/orders/{order['order_id']}/events"
    assert signed_up().get(path).status_code == 404

    answer = client.get(path)
    assert answer.headers["content-type"].startswith("text/event-stream")
    assert "no-store" in answer.headers["cache-control"]
    updates = [json.loads(line[6:]) for line in answer.text.splitlines() if line.startswith("data: ")]
    assert (updates[-1]["status"], updates[-1]["next_step"]) == ("DELIVERED", None)
    history = [change["status"] for change in updates[-1]["history"]]
    assert history == ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
    seen = [update["status"] for update in updates]
    assert len(set(seen)) == len(seen)


def test_the_docs_describe_every_route(new_client):
    client = new_client()
    assert client.get("/docs").status_code == 200
    spec = client.get("/openapi.json").json()
    for path, methods in spec["paths"].items():
        for method, route in methods.items():
            assert route["tags"], (method, path)
            refusal = route["responses"].get("422")
            assert path == "/api/health" or refusal["content"]["application/json"]["schema"]["$ref"].endswith(
                "ErrorBody"
            )
    assert client.get("/api/health").json() == {"status": "ok", "restaurants": 120, "dishes": 3000}


def test_the_examples_on_the_docs_page_work(new_client, signed_up):
    """A judge who presses Execute without changing anything must not get an error."""
    client = new_client()
    schemas = client.get("/openapi.json").json()["components"]["schemas"]

    def example(name):
        return schemas[name]["examples"][0]

    token = client.post("/api/eval/token", json=example("EvalProfile")).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    assert client.post("/api/cart/items", json=example("AddItemInput")).status_code == 200
    assert client.patch("/api/cart/items", json=example("UpdateItemInput")).status_code == 200
    preview = client.post("/api/orders/preview", json=example("PreviewInput"))
    assert preview.status_code == 200
    assert client.post("/api/orders", json={"confirmation_id": preview.json()["confirmation_id"]}).status_code == 200
    assert new_client().post("/api/auth/signup", json=example("SignupInput")).status_code == 201
    assert signed_up().patch("/api/profile", json=example("ProfilePatch")).status_code == 200
    # These two need a value only the reader has, so they must at least be valid input.
    assert new_client().post("/api/auth/login", json=example("LoginInput")).status_code == 401
    assert client.post("/api/orders", json=example("PlaceInput")).json()["error"]["code"] == "CONFIRMATION_INVALID"
