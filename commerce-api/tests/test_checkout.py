from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, time
from threading import Barrier
from types import SimpleNamespace

import pytest
from sqlalchemy import update
from sqlalchemy.event import listen, remove

from app.db.models import AuditEntry, Dish, Restaurant
from app.domain.audit import read_audit
from app.domain.cart import add_to_cart, update_cart_item, view_cart
from app.domain.checkout import place_order, preview_order
from app.domain.orders import cancel_order, list_orders, track_order
from app.domain.policy import takes_orders
from app.domain.users import update_profile
from app.schemas import AddItemInput, PreviewInput, ProfilePatch, UpdateItemInput
from app.settings import Settings
from tests.conftest import RESTAURANTS, Clock, code, data, find_dish, is_open_at

# A ₹343 veg dish with no allergens at R001 in Bengaluru.
DISH = "D0001"


def add(ctx, dish=DISH, quantity=1, **more):
    return add_to_cart(ctx, AddItemInput(dish_id=dish, quantity=quantity, **more))


def set_quantity(ctx, quantity, dish=DISH):
    return update_cart_item(ctx, UpdateItemInput(dish_id=dish, quantity=quantity))


def preview(ctx, **options):
    return preview_order(ctx, PreviewInput(**options))


def order_now(ctx):
    placed = data(place_order(ctx, data(preview(ctx)).confirmation_id))
    assert placed.status == "placed"
    return placed.order


@pytest.fixture
def with_cart(new_user):
    def make(quantity=1, clock=None, **profile):
        ctx = new_user(clock, **profile)
        data(add(ctx, quantity=quantity))
        return ctx

    return make


@contextmanager
def changed(sessions, table, row_id, **values):
    """Changes a row, and puts it back afterwards."""
    with sessions.begin() as db:
        row = db.get_one(table, row_id)
        before = {name: getattr(row, name) for name in values}
        db.execute(update(table).where(table.id == row_id).values(**values))
    try:
        yield
    finally:
        with sessions.begin() as db:
            db.execute(update(table).where(table.id == row_id).values(**before))


class TestCart:
    def test_adds_up_quantities_and_zero_removes(self, with_cart):
        ctx = with_cart(2)
        cart = data(add(ctx))
        assert (cart.total, cart.items[0].quantity) == (1029, 3)
        assert data(set_quantity(ctx, 2)).total == 686
        cart = data(set_quantity(ctx, 0))
        assert (cart.total, cart.items, cart.restaurant) == (0, [], None)

    def test_a_second_restaurant_needs_the_users_agreement(self, with_cart):
        ctx = with_cart()
        other = find_dish(lambda d, r: r["city"] == "Bengaluru" and r["is_open"] and r["id"] != "R001")
        assert code(add(ctx, other)) == "DIFFERENT_RESTAURANT"
        cart = data(add(ctx, other, replace_cart=True))
        assert [(line.dish_id, line.quantity) for line in cart.items] == [(other, 1)]

    def test_an_allergy_from_chat_survives_a_refusal_and_an_emptied_cart(self, new_user):
        ctx = new_user()
        peanut = find_dish(lambda d, r: r["id"] == "R001" and "peanut" in d["allergens"])
        assert code(add(ctx, peanut, avoid_allergens=["Peanuts"])) == "ALLERGEN"
        data(add(ctx))
        data(set_quantity(ctx, 0))
        assert code(add(ctx, peanut)) == "ALLERGEN"

    def test_closed_far_away_unknown_and_too_many(self, new_user, with_cart):
        ctx = new_user()
        closed = find_dish(lambda d, r: not r["is_open"] and r["city"] == "Bengaluru")
        assert code(add(ctx, closed)) == "RESTAURANT_CLOSED"
        assert code(add(ctx, find_dish(lambda d, r: r["is_open"] and r["city"] == "Delhi"))) == "OUT_OF_AREA"
        assert code(add(ctx, "D9999")) == "NOT_FOUND"
        assert code(add(with_cart(50))) == "QUANTITY_LIMIT"


class TestConfirmation:
    def test_a_valid_one_orders_once(self, with_cart):
        ctx = with_cart()
        confirmation = data(preview(ctx)).confirmation_id
        first = data(place_order(ctx, confirmation))
        assert (first.status, first.order.status, first.order.total) == ("placed", "PLACED", 343)
        assert view_cart(ctx).items == []
        again = place_order(ctx, confirmation)
        assert code(again) == "CONFIRMATION_USED"
        assert again.details == {"order_id": first.order.order_id}
        assert len(list_orders(ctx)) == 1

    def test_made_up_someone_elses_or_expired(self, with_cart):
        clock = Clock()
        ctx = with_cart(clock=clock)
        confirmation = data(preview(ctx)).confirmation_id
        assert code(place_order(ctx, "cnf_made_up")) == "CONFIRMATION_INVALID"
        assert code(place_order(with_cart(), confirmation)) == "CONFIRMATION_INVALID"
        clock.forward(minutes=10)
        assert code(place_order(ctx, confirmation)) == "CONFIRMATION_EXPIRED"
        assert list_orders(ctx) == []

    def test_any_cart_change_voids_it_even_one_that_is_undone(self, with_cart):
        ctx = with_cart()
        confirmation = data(preview(ctx)).confirmation_id
        data(set_quantity(ctx, 2))
        data(set_quantity(ctx, 1))
        assert code(place_order(ctx, confirmation)) == "CART_CHANGED"

    def test_a_new_address_voids_it(self, with_cart):
        ctx = with_cart()
        confirmation = data(preview(ctx)).confirmation_id
        update_profile(ctx, ProfilePatch(address="12 New Road"))
        assert code(place_order(ctx, confirmation)) == "CART_CHANGED"

    def test_a_price_change_voids_it(self, with_cart, sessions):
        ctx = with_cart()
        confirmation = data(preview(ctx)).confirmation_id
        with changed(sessions, Dish, DISH, price=344):
            assert code(place_order(ctx, confirmation)) == "CART_CHANGED"

    def test_a_diet_allergen_or_opening_change_is_caught(self, new_user, sessions):
        ctx = new_user()
        data(add(ctx, find_dish(lambda d, r: r["id"] == "R001" and "gluten" in d["allergens"])))
        confirmation = data(preview(ctx)).confirmation_id
        update_profile(ctx, ProfilePatch(allergens=["gluten"]))
        assert code(place_order(ctx, confirmation)) == "ALLERGEN"
        update_profile(ctx, ProfilePatch(allergens=[]))
        with changed(sessions, Restaurant, "R001", is_open=False):
            assert code(place_order(ctx, confirmation)) == "RESTAURANT_CLOSED"
        assert list_orders(ctx) == []

    def test_an_empty_cart_or_a_broken_limit_gets_no_id(self, new_user, with_cart):
        assert code(preview(new_user())) == "CART_EMPTY"
        assert code(preview(with_cart(), max_total=342)) == "OVER_REQUEST_LIMIT"
        assert code(preview(with_cart(), max_total=343)) == "ok"

    def test_ten_calls_at_the_same_moment_make_one_order(self, with_cart):
        """On a real Postgres server with ten connections, so this tests the lock itself."""
        ctx = with_cart()
        confirmation = data(preview(ctx)).confirmation_id
        start = Barrier(10)

        def place(_):
            start.wait()
            return place_order(ctx, confirmation)

        with ThreadPoolExecutor(10) as pool:
            results = [code(result) for result in pool.map(place, range(10))]
        assert sorted(results) == ["CONFIRMATION_USED"] * 9 + ["ok"]
        assert len(list_orders(ctx)) == 1

    def test_cart_edits_at_the_same_moment_are_not_lost(self, new_user):
        ctx = new_user()
        start = Barrier(10)

        def add_one(_):
            start.wait()
            return add(ctx)

        with ThreadPoolExecutor(10) as pool:
            assert {code(result) for result in pool.map(add_one, range(10))} == {"ok"}
        assert view_cart(ctx).items[0].quantity == 10
        assert read_audit(ctx).intact


class TestLargeOrders:
    def test_above_2000_needs_a_second_confirmation(self, with_cart):
        ctx = with_cart(6)  # 2,058
        first = data(preview(ctx))
        assert first.needs_second_confirmation
        second = data(place_order(ctx, first.confirmation_id))
        assert second.status == "needs_second_confirmation"
        assert list_orders(ctx) == []
        assert code(place_order(ctx, first.confirmation_id)) == "CONFIRMATION_USED"
        assert data(place_order(ctx, second.confirmation_id)).status == "placed"

    @pytest.mark.parametrize(("price", "status"), [(2000, "placed"), (2001, "needs_second_confirmation")])
    def test_the_boundary(self, with_cart, sessions, price, status):
        with changed(sessions, Dish, DISH, price=price):
            ctx = with_cart()
            assert data(place_order(ctx, data(preview(ctx)).confirmation_id)).status == status

    def test_over_the_usual_budget_warns_but_does_not_block(self, with_cart):
        ctx = with_cart(budget=300)
        shown = data(preview(ctx))
        assert "over your usual budget" in shown.warnings[0]
        assert data(place_order(ctx, shown.confirmation_id)).status == "placed"


class TestOrders:
    def test_every_status_happens_at_the_promised_time(self, with_cart):
        clock = Clock()
        ctx = with_cart(clock=clock)
        order = order_now(ctx)
        # Nobody looks until long after delivery, yet the history has the right times.
        clock.forward(days=1)
        done = data(track_order(ctx, order.order_id))
        steps = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
        assert [change.status for change in done.history] == steps
        assert (done.history[-1].at - order.placed_at).total_seconds() == order.eta_minutes * 5
        assert (done.status, done.minutes_remaining, done.next_step) == ("DELIVERED", 0, None)

    def test_cancelling_goes_by_the_clock_and_not_by_the_last_status_read(self, with_cart):
        clock = Clock()
        ctx = with_cart(clock=clock)
        assert data(cancel_order(ctx, order_now(ctx).order_id)).status == "CANCELLED"
        data(add(ctx))
        late = order_now(ctx)
        clock.forward(seconds=30)
        assert code(cancel_order(ctx, late.order_id)) == "TOO_LATE_TO_CANCEL"

    def test_another_user_cannot_see_or_cancel_it(self, with_cart, new_user):
        order = order_now(with_cart())
        stranger = new_user()
        assert code(track_order(stranger, order.order_id)) == "NOT_FOUND"
        assert code(cancel_order(stranger, order.order_id)) == "NOT_FOUND"
        assert list_orders(stranger) == []


def test_a_long_history_costs_no_more_queries_than_a_short_one(with_cart, sessions):
    """Genie reads this list for every message. It once took three queries per order."""
    ctx, asked = with_cart(), []
    order_now(ctx)
    engine = sessions.kw["bind"]
    listen(engine, "before_cursor_execute", log := lambda *event: asked.append(event[2]))
    try:
        assert len(list_orders(ctx)) == 1
        for_one = len(asked)
        for _ in range(3):
            data(add(ctx, quantity=2))
            order_now(ctx)
        asked.clear()
        found = list_orders(ctx)
    finally:
        remove(engine, "before_cursor_execute", log)
    assert len(asked) == for_one <= 5
    # Every order still has its own dishes and history.
    assert sorted(order.items[0].quantity for order in found) == [1, 2, 2, 2]
    assert [[change.status for change in order.history] for order in found] == [["PLACED"]] * 4


def test_the_audit_can_be_checked_without_reading_all_of_it(with_cart):
    ctx = with_cart()
    data(add(ctx))
    place_order(ctx, "cnf_made_up")
    assert [entry.action for entry in read_audit(ctx, newest=1).entries] == ["place_order"]
    assert (read_audit(ctx, newest=0).entries, read_audit(ctx, newest=0).intact) == ([], True)


def test_the_audit_trail_records_refusals_and_detects_an_edit(with_cart, sessions):
    ctx = with_cart()
    place_order(ctx, "cnf_made_up")
    order_now(ctx)
    trail = read_audit(ctx)
    assert trail.intact
    assert [(e.action, e.outcome) for e in trail.entries] == [
        ("add_to_cart", "allowed"),
        ("place_order", "refused"),
        ("preview_order", "allowed"),
        ("place_order", "allowed"),
    ]
    refused = trail.entries[1].id
    with sessions.begin() as db:
        db.execute(update(AuditEntry).where(AuditEntry.id == refused).values(outcome="allowed"))
    trail = read_audit(ctx)
    assert (trail.intact, trail.broken_at) == (False, refused)


def test_nothing_but_a_confirmed_yes_creates_an_order(with_cart, new_user):
    """The order trigger (M3), step by step: the number of orders moves once, and only at the end."""
    clock = Clock()
    ctx, stranger = with_cart(clock=clock), new_user(clock)

    def orders():
        return len(list_orders(ctx))

    first = data(preview(ctx)).confirmation_id
    assert orders() == 0, "a preview is not an order"
    for wrong in ("yes", "", "cnf_made_up", first[:-1]):
        assert code(place_order(ctx, wrong)) == "CONFIRMATION_INVALID"
    assert code(place_order(stranger, first)) == "CONFIRMATION_INVALID"
    data(set_quantity(ctx, 2))
    assert code(place_order(ctx, first)) == "CART_CHANGED"
    late = data(preview(ctx)).confirmation_id
    clock.forward(minutes=11)
    assert code(place_order(ctx, late)) == "CONFIRMATION_EXPIRED"
    assert orders() == 0
    good = data(preview(ctx)).confirmation_id
    assert data(place_order(ctx, good)).status == "placed"
    assert orders() == 1
    assert code(place_order(ctx, good)) == "CONFIRMATION_USED"
    assert orders() == 1


def india(hour, minute=0, second=0):
    """A clock that shows this time in India, which is five and a half hours ahead."""
    clock = Clock(datetime(2026, 12, 22, tzinfo=UTC))
    clock.forward(hours=hour - 5.5, minutes=minute, seconds=second)
    return clock


# R001 in Bengaluru opens 10:00-23:00, R020 in Mumbai 18:00-02:00.
LATE = find_dish(lambda d, r: r["id"] == "R020")


class TestOpeningHours:
    @pytest.mark.parametrize(
        ("dish", "city", "time", "answer"),
        [
            (DISH, "Bengaluru", (9, 59, 59), "RESTAURANT_CLOSED"),
            (DISH, "Bengaluru", (10,), "ok"),
            (DISH, "Bengaluru", (22, 59, 59), "ok"),
            (DISH, "Bengaluru", (23,), "RESTAURANT_CLOSED"),
            (LATE, "Mumbai", (17, 59, 59), "RESTAURANT_CLOSED"),
            (LATE, "Mumbai", (18,), "ok"),
            (LATE, "Mumbai", (0, 30), "ok"),
            (LATE, "Mumbai", (1, 59, 59), "ok"),
            (LATE, "Mumbai", (2,), "RESTAURANT_CLOSED"),
        ],
    )
    def test_to_the_second(self, new_user, dish, city, time, answer):
        assert code(add(new_user(india(*time), city=city), dish)) == answer

    def test_every_restaurant_at_every_hour(self):
        for place in RESTAURANTS.values():
            for minutes in range(0, 24 * 60, 30):
                open_now = takes_orders(SimpleNamespace(**place), time(minutes // 60, minutes % 60))
                assert open_now == is_open_at(place, minutes), (place["id"], minutes)
                assert not (open_now and 2 * 60 <= minutes < 10 * 60), "nobody cooks between 2 and 10"

    def test_closed_for_good_stays_closed_at_every_hour(self, new_user):
        closed = find_dish(lambda d, r: not r["is_open"] and r["city"] == "Bengaluru")
        for hour in range(24):
            refused = add(new_user(india(hour)), closed)
            assert code(refused) == "RESTAURANT_CLOSED" and "from" not in refused.message

    def test_a_preview_from_before_closing_cannot_be_placed_after_it(self, with_cart):
        clock = india(22, 55)
        ctx = with_cart(clock=clock)
        confirmation = data(preview(ctx)).confirmation_id
        clock.forward(minutes=6)
        refused = place_order(ctx, confirmation)
        assert code(refused) == "RESTAURANT_CLOSED" and "from 10:00 to 23:00" in refused.message
        assert code(preview(ctx)) == "RESTAURANT_CLOSED"
        assert list_orders(ctx) == []
        # The cart is kept for the morning, and says why it has to wait.
        shown = view_cart(ctx)
        assert shown.items and "is closed now" in shown.warnings[0]
        clock.forward(hours=11)
        assert order_now(ctx).status == "PLACED"

    def test_the_second_yes_of_a_large_order_cannot_come_after_closing(self, with_cart):
        clock = india(22, 55)
        ctx = with_cart(6, clock=clock, budget=5000)
        first = data(place_order(ctx, data(preview(ctx)).confirmation_id))
        assert first.status == "needs_second_confirmation"
        clock.forward(minutes=6)
        assert code(place_order(ctx, first.confirmation_id)) == "RESTAURANT_CLOSED"

    def test_an_order_from_before_closing_is_still_tracked_and_cancelled(self, with_cart):
        clock = india(22, 59, 58)
        ctx = with_cart(clock=clock)
        order = order_now(ctx)
        clock.forward(seconds=4)
        assert data(track_order(ctx, order.order_id)).status == "PLACED"
        assert data(cancel_order(ctx, order.order_id)).status == "CANCELLED"

    def test_can_be_switched_off_for_evals_and_is_on_otherwise(self, new_user, settings):
        assert Settings.model_fields["opening_hours"].default is True
        settings(OPENING_HOURS="false")
        assert code(add(new_user(india(3)))) == "ok"
        closed = find_dish(lambda d, r: not r["is_open"] and r["city"] == "Bengaluru")
        assert code(add(new_user(india(12)), closed)) == "RESTAURANT_CLOSED"
