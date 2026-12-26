"""Sign-up, login, profile and tokens (M1)."""

from typing import Annotated

from fastapi import APIRouter, Cookie, Depends, Query, Response

from app.domain.audit import read_audit
from app.domain.checkout import ACCOUNT_NEEDED
from app.domain.context import Ctx, utc_now
from app.domain.users import (
    create_guest,
    create_user,
    get_profile,
    guest_of,
    issue_token,
    log_in,
    revoke_assistants,
    revoke_token,
    sign_up,
    take_over,
    update_profile,
    verify_token,
)
from app.http.deps import (
    SESSION_COOKIE,
    CurrentUser,
    Database,
    WebUser,
    check_origin,
    limit_or_refuse,
    per_minute,
    start_session,
)
from app.http.errors import COMMON_ERRORS, LIMIT_ERRORS, SIGNED_IN_ERRORS, Refused, unwrap
from app.schemas import (
    AuditTrail,
    Done,
    ErrorBody,
    EvalProfile,
    GuestInput,
    IssuedToken,
    LoggedIn,
    LoginInput,
    ProfilePatch,
    ProfileView,
    Revoked,
    SignupInput,
    TokenOnly,
)
from app.settings import get_settings

public = APIRouter(responses=COMMON_ERRORS | LIMIT_ERRORS)
private = APIRouter(responses=SIGNED_IN_ERRORS)

SessionCookie = Annotated[str | None, Cookie(alias=SESSION_COOKIE, include_in_schema=False)]


@public.post(
    "/eval/token",
    tags=["Start here"],
    dependencies=[Depends(per_minute("eval-token", lambda: get_settings().eval_tokens_per_minute))],
)
def create_test_token(profile: EvalProfile, sessions: Database) -> TokenOnly:
    """Creates a fresh user with this profile and returns their token.

    Copy the token, press the green **Authorize** button and paste it. Every other
    call then acts as that user. It works on the MCP server too.

    This always creates a new user. It never returns a token for an existing account.
    """
    user_id = create_user(sessions, profile, name="Eval user")
    assert user_id  # only an email can clash, and this user has none
    return TokenOnly(token=issue_token(sessions, user_id, "eval", utc_now()).token)


@public.post(
    "/auth/signup",
    tags=["Accounts"],
    status_code=201,
    dependencies=[Depends(per_minute("signup", lambda: 10))],
    responses={409: {"model": ErrorBody, "description": "The email already has an account"}},
)
def signup(form: SignupInput, sessions: Database, response: Response, session: SessionCookie = None) -> Done:
    """Creates an account and logs it in with a session cookie. A visitor keeps their cart and chat."""
    guest = guest_of(sessions, session, utc_now())
    start_session(sessions, response, unwrap(sign_up(sessions, form, Ctx(sessions, guest, "web") if guest else None)))
    if guest and session:
        # The account gets a session of its own. One that existed before the password must not open it.
        revoke_token(sessions, session, utc_now())
    return Done()


@public.post(
    "/auth/guest",
    tags=["Accounts"],
    status_code=201,
    # Each visitor may write 20 messages a minute, and every message costs model calls.
    dependencies=[Depends(per_minute("guest", lambda: 5))],
)
def visit(form: GuestInput, sessions: Database, response: Response, session: SessionCookie = None) -> Done:
    """Lets somebody look around, fill a cart and talk to Genie before they sign up. They cannot order yet."""
    # Somebody who has a session keeps it. A second click must not throw a cart away.
    if not (session and verify_token(sessions, session, ("web",), utc_now())):
        start_session(sessions, response, create_guest(sessions, form))
    return Done()


@public.post(
    "/auth/login",
    tags=["Accounts"],
    dependencies=[Depends(per_minute("login", lambda: 20))],
    responses={401: {"model": ErrorBody, "description": "Wrong email or password"}},
)
def login(form: LoginInput, sessions: Database, response: Response, session: SessionCookie = None) -> LoggedIn:
    """Logs in with a session cookie. The demo accounts are listed in the README."""
    # Why: also limited per account, so guessing from many addresses does not help.
    limit_or_refuse(sessions, f"login-email:{form.email}", 10)
    user_id = unwrap(log_in(sessions, form.email, form.password))
    kept = True
    if session and (guest := guest_of(sessions, session, utc_now())):
        kept = take_over(Ctx(sessions, user_id, "web"), guest)
        revoke_token(sessions, session, utc_now())
    start_session(sessions, response, user_id)
    return LoggedIn(cart_kept=kept)


@public.post("/auth/logout", tags=["Accounts"], dependencies=[Depends(check_origin)])
def logout(sessions: Database, response: Response, session: SessionCookie = None) -> Done:
    """Ends the session on the server too, so a copied cookie stops working."""
    if session:
        revoke_token(sessions, session, utc_now())
    response.delete_cookie(SESSION_COOKIE)
    return Done()


@private.get("/profile", tags=["Accounts"])
def read_profile(ctx: CurrentUser) -> ProfileView:
    """Diet, allergens, address and budget. These decide what every search and cart allows."""
    return get_profile(ctx)


@private.patch("/profile", tags=["Accounts"])
def change_profile(patch: ProfilePatch, ctx: WebUser) -> ProfileView:
    """Needs the login cookie. An assistant's token gets 401, or it could switch off its own guardrails."""
    return unwrap(update_profile(ctx, patch))


@private.post("/tokens", tags=["Accounts"])
def create_assistant_token(ctx: WebUser) -> IssuedToken:
    """Creates a token to connect an AI assistant to the MCP server. Needs the login cookie."""
    if get_profile(ctx).is_guest:
        raise Refused(ACCOUNT_NEEDED)
    return issue_token(ctx.sessions, ctx.user_id, "mcp", ctx.now())


@private.delete("/tokens", tags=["Accounts"])
def disconnect_assistants(ctx: CurrentUser) -> Revoked:
    """Disconnects every assistant at once. The user stays logged in."""
    return revoke_assistants(ctx)


@private.get("/audit", tags=["Audit"])
def audit_trail(
    ctx: CurrentUser,
    newest: Annotated[int | None, Query(ge=0, description="Return only this many of the newest entries")] = None,
) -> AuditTrail:
    """Every change that was allowed or refused for this user, and whether the whole record is intact."""
    return read_audit(ctx, newest)
