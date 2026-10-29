"""Stable errors without reflecting validation input, credentials, or remote URLs."""

import logging
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from app.core.config import get_settings

logger = logging.getLogger(__name__)


def error_response(request: Request, status: int, detail, headers=None) -> JSONResponse:
    code = detail.get("code", f"HTTP_{status}") if isinstance(detail, dict) else f"HTTP_{status}"
    message = detail.get("message", "请求失败") if isinstance(detail, dict) else detail if isinstance(detail, str) else "请求参数无效"
    return JSONResponse(status_code=status, content={"code": code, "message": message, "request_id": request.state.request_id, "detail": detail}, headers=headers)


def install_http_handling(app: FastAPI) -> None:
    @app.middleware("http")
    async def request_context(request: Request, call_next):
        request.state.request_id = uuid4().hex
        origin = request.headers.get("origin")
        allowed = {str(request.base_url).rstrip("/"), *get_settings().backend_cors_origins}
        if request.method not in {"GET", "HEAD", "OPTIONS"} and origin and origin not in allowed:
            response = error_response(request, 403, {"code": "ORIGIN_NOT_ALLOWED", "message": "请求来源未授权"})
        else:
            try:
                response = await call_next(request)
            except Exception as exc:  # noqa: BLE001 - final HTTP boundary, redact sensitive exceptions
                # Exception messages may include DB parameters or API keys. Log only type + reference.
                logger.error("request_id=%s exception_type=%s", request.state.request_id, type(exc).__name__)
                response = error_response(request, 500, {"code": "INTERNAL_ERROR", "message": "服务暂时不可用，请向管理员提供请求编号"})
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        if "Cache-Control" not in response.headers:
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        return error_response(request, exc.status_code, exc.detail, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Deliberately omit input and ctx: both can contain submitted secrets.
        detail = [{key: row[key] for key in ("type", "loc", "msg")} for row in exc.errors()]
        return error_response(request, 422, detail)
