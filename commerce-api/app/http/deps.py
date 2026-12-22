"""Who is asking, through which door, and how often.

Why: checks written once here cannot be forgotten in one of twenty routes.
"""

from collections.abc import Callable
from hmac import compare_digest
from typing import Annotated, cast
from uuid import UUID

from fastapi import Depends, Request, Response
from fastapi.security import APIKeyCookie, HTTPAuthorizationCredentials, HTTPBearer

from app.db.session import Sessions, get_sessions
from app.domain.context import Channel, Ctx, utc_now
from app.domain.ratelimit import within_limit
from app.domain.result import Code, Refusal
from app.domain.users import TokenKind, issue_token, verify_token
from app.http.errors import Refused
from app.settings import get_settings

SESSION_COOKIE = "twiggy_session"

Database = Annotated[Sessions, Depends(get_sessions)]

_bearer = HTTPBearer(
    scheme_name="Token", auto_error=False, description="A token from `POST /api/eval/token` or `POST /api/tokens`"
)
_cookie = APIKeyCookie(
    scheme_name="Login cookie", name=SESSION_COOKIE, auto_error=False, description="Set by signing up or logging in"
)


def _from_our_web_app(request: Request) -> bool:
    """True if the request was passed on by our own Next.js deployment.

    Why: that deployment stands between the visitor and this API, so the visitor's
    address and the channel (chat or MCP) arrive as headers. Anyone can send
    headers, so they count only together with a secret both deployments share.
    """
    secret = get_settings().proxy_secret
    sent = request.headers.get("x-twiggy-proxy-secret", "")
    return secret is not None and compare_digest(sent.encode(), secret.encode())


def client_ip(request: Request) -> str:
    if _from_our_web_app(request) and (visitor := request.headers.get("x-twiggy-client-ip")):
        return visitor
    # Vercel sets x-real-ip itself, so a caller cannot fake it there.
    return request.headers.get("x-real-ip") or (request.client.host if request.client else "unknown")


def _channel(request: Request, otherwise: Channel) -> Channel:
    channel = request.headers.get("x-twiggy-channel")
    return cast(Channel, channel) if channel in ("mcp", "genie") and _from_our_web_app(request) else otherwise


def check_origin(request: Request) -> None:
    """Why (M1): browsers attach cookies to requests started by other sites. A
    change sent with a cookie must come from our own pages or from these docs."""
    origin = request.headers.get("origin")
    if request.method == "GET" or "authorization" in request.headers or origin is None:
        return
    own = {f"{scheme}://{request.headers.get('host')}" for scheme in ("http", "https")}
    if origin not in own | get_settings().allowed_origins:
        raise Refused(Refusal(Code.UNAUTHORIZED, "This request came from another site."))


def _signed_in(
    request: Request,
    sessions: Sessions,
    bearer: HTTPAuthorizationCredentials | None,
    cookie: str | None,
    kinds: tuple[TokenKind, ...],
) -> Ctx:
    check_origin(request)
    user_id: UUID | None = None
    # Genie works with the user's login cookie. When the web app says that a request comes from
    # Genie, it is recorded as such, and like any assistant it cannot change the profile.
    via = _channel(request, "web")
    if "authorization" in request.headers:
        via = _channel(request, "api")
        user_id = verify_token(sessions, bearer.credentials, kinds, utc_now()) if bearer else None
    elif cookie:
        user_id = verify_token(sessions, cookie, ("web",), utc_now())
    if user_id is None:
        raise Refused(Refusal(Code.UNAUTHORIZED, "Log in, or send a valid bearer token."))
    return Ctx(sessions, user_id, via)


def current_user(
    request: Request,
    sessions: Database,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    cookie: Annotated[str | None, Depends(_cookie)],
) -> Ctx:
    return _signed_in(request, sessions, bearer, cookie, ("mcp", "eval"))


CurrentUser = Annotated[Ctx, Depends(current_user)]


def chat_user(
    request: Request,
    sessions: Database,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    cookie: Annotated[str | None, Depends(_cookie)],
) -> Ctx:
    """Why (M1): an outside assistant may order for a user, but their conversation with
    Genie is none of its business. Only a login or a test token can read or add to it."""
    return _signed_in(request, sessions, bearer, cookie, ("eval",))


ChatUser = Annotated[Ctx, Depends(chat_user)]


def web_user(ctx: CurrentUser) -> Ctx:
    """Why (M5): an assistant's token must not switch off its own guardrails by
    editing the profile, or outlive being revoked by creating another token."""
    if ctx.via != "web":
        raise Refused(Refusal(Code.UNAUTHORIZED, "This can only be done on the Twiggy website, while logged in."))
    return ctx


WebUser = Annotated[Ctx, Depends(web_user)]


def limit_or_refuse(sessions: Sessions, key: str, limit: int) -> None:
    if not within_limit(sessions, key, limit, utc_now()):
        raise Refused(Refusal(Code.RATE_LIMITED, "Too many requests.", "Wait a minute and try again."))


def per_minute(name: str, limit: Callable[[], int]) -> Callable[..., None]:
    """Limits requests from one address. For routes that need no login."""

    def check(request: Request, sessions: Database) -> None:
        check_origin(request)
        limit_or_refuse(sessions, f"{name}:{client_ip(request)}", limit())

    return check


def start_session(sessions: Sessions, response: Response, user_id: UUID) -> None:
    issued = issue_token(sessions, user_id, "web", utc_now())
    # Not readable by page scripts, and not sent along with most cross-site requests.
    response.set_cookie(
        SESSION_COOKIE,
        issued.token,
        expires=issued.expires_at,
        httponly=True,
        samesite="lax",
        secure=get_settings().vercel,
    )
