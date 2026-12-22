"""How a refusal becomes a response. Every error in the API has the same shape."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.domain.result import Code, Refusal
from app.schemas import ErrorBody

_STATUS = {
    Code.NOT_FOUND: 404,
    Code.INVALID_INPUT: 400,
    Code.UNAUTHORIZED: 401,
    Code.LOGIN_FAILED: 401,
    Code.RATE_LIMITED: 429,
    Code.EMAIL_TAKEN: 409,
    Code.INTERNAL: 500,
}
# 422 means "understood, but a rule says no".
_RULE_SAID_NO = 422


class Refused(Exception):
    """Carries a refusal out of a route. Raised only after the transaction has committed."""

    def __init__(self, refusal: Refusal) -> None:
        self.refusal = refusal


def unwrap[T](result: T | Refusal) -> T:
    if isinstance(result, Refusal):
        raise Refused(result)
    return result


def _response(refusal: Refusal, status: int | None = None) -> JSONResponse:
    error = {"code": refusal.code, "message": refusal.message, "next_step": refusal.next_step, **refusal.details}
    return JSONResponse({"error": error}, status or _STATUS.get(refusal.code, _RULE_SAID_NO))


def add_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(Refused)
    async def refused(_: Request, error: Refused) -> JSONResponse:
        return _response(error.refusal)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, error: RequestValidationError) -> JSONResponse:
        # The rejected value is left out, because it may be a password.
        issues = [f"{'.'.join(str(part) for part in e['loc'][1:]) or 'body'}: {e['msg']}" for e in error.errors()]
        return _response(Refusal(Code.INVALID_INPUT, "; ".join(issues)))

    @app.exception_handler(HTTPException)
    async def http(_: Request, error: HTTPException) -> JSONResponse:
        code = Code.NOT_FOUND if error.status_code == 404 else Code.INVALID_INPUT
        return _response(Refusal(code, str(error.detail)), error.status_code)

    @app.exception_handler(Exception)
    async def failed(_: Request, __: Exception) -> JSONResponse:
        # The server logs the details. A caller gets no internals.
        return _response(Refusal(Code.INTERNAL, "Something went wrong. Nothing was changed."))


def _documented(description: str) -> dict[str, object]:
    # Spelled out, because errors are JSON even on the route that streams events.
    schema = {"$ref": f"#/components/schemas/{ErrorBody.__name__}"}
    return {"description": description, "content": {"application/json": {"schema": schema}}}


COMMON_ERRORS: dict[int | str, dict[str, object]] = {
    400: _documented("The input is not valid"),
    # Also replaces FastAPI's own 422, which this API never sends.
    422: _documented("Understood, but a rule says no. `code` says which one"),
}
SIGNED_IN_ERRORS = COMMON_ERRORS | {401: _documented("No valid token or session")}
ITEM_ERRORS: dict[int | str, dict[str, object]] = {404: _documented("Not found, or it belongs to someone else")}
LIMIT_ERRORS: dict[int | str, dict[str, object]] = {429: _documented("Too many requests")}
