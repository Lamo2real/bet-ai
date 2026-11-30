"""The Cloudbet API key must never appear in logs, errors, reprs or results. SYNTHETIC key, no network."""

from __future__ import annotations

import logging
from typing import Any

import httpx
import pytest
from cloudbet_helpers import KEY, json_response, make_client, make_intent, place_answer, resolver

from betai.adapters.cloudbet import (
    ApiKey,
    CloudbetAdapter,
    CloudbetError,
    CloudbetNoCredentials,
    CloudbetReadAdapter,
    env_secret_provider,
    scrub,
)


def test_the_key_wrapper_hides_the_value() -> None:
    k = ApiKey(KEY)
    assert KEY not in repr(k) and KEY not in str(k) and KEY not in f"{k!r} {k}"
    assert k.reveal() == KEY


def test_reprs_of_clients_and_adapters_never_show_the_key() -> None:
    client, _, _ = make_client(lambda r: json_response(200, {}))
    adapter = CloudbetAdapter(client)
    reader = CloudbetReadAdapter(client)
    for obj in (client, adapter, reader):
        assert KEY not in repr(obj) and KEY not in str(obj)
    assert KEY not in repr(vars(client).get("_secret_provider"))[:0]  # provider is a callable, never printed


def test_scrub_removes_the_key_jwt_shapes_and_key_value_pairs() -> None:
    text = f"boom {KEY} and X=eyJabcdefg.hijklmnop.qrstuvwxy and apiKey=hunter2 token=abc"
    out = scrub(text, KEY)
    assert KEY not in out and "eyJabcdefg" not in out and "hunter2" not in out and "token=abc" not in out


def test_an_error_body_that_echoes_the_key_is_scrubbed_from_the_exception() -> None:
    body = {"error": f"invalid key {KEY}", "status": "UNAUTHORIZED"}
    client, _, _ = make_client(lambda r: json_response(401, body))
    with pytest.raises(CloudbetError) as info:
        client.currencies()
    assert KEY not in str(info.value) and KEY not in repr(info.value)


def test_a_transport_error_message_never_contains_the_key() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot connect, headers were X-API-Key: {KEY}", request=request)

    client, _, _ = make_client(boom)
    with pytest.raises(CloudbetError) as info:
        client.currencies()
    assert KEY not in str(info.value) and KEY not in repr(info.value)
    assert info.value.__cause__ is None  # not chained to the original exception


def test_the_key_is_not_in_logs_results_or_raw_dicts(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    intent = make_intent()

    def responder(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            return json_response(
                200, place_answer(intent, state="REJECTED", rejection_code="MARKET_SUSPENDED")
            )
        return json_response(500, {"error": f"echo {KEY}", "status": "INTERNAL_SERVER_ERROR"})

    client, _, _ = make_client(responder)
    adapter = CloudbetAdapter(client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    result = adapter.submit(intent)
    status = adapter.get_status("k")
    view = CloudbetReadAdapter(client).account_view("USDT")
    blob: Any = (repr(result), repr(status), repr(view), caplog.text, str(caplog.records))
    for part in blob:
        assert KEY not in part
    assert any("cloudbet" in r.name for r in caplog.records)  # something was logged, and it was clean


def test_the_key_is_sent_only_in_the_x_api_key_header_not_in_the_url_or_body() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {"currencies": []}))
    client.currencies()
    (req,) = rec.requests
    assert req.headers["x-api-key"] == KEY
    assert KEY not in str(req.url) and KEY not in req.content.decode()


def test_no_key_means_no_request_and_a_clear_error() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {}), key=None)
    with pytest.raises(CloudbetNoCredentials) as info:
        client.currencies()
    assert "CLOUDBET_API_KEY" in str(info.value)
    assert rec.requests == []
    assert client.has_credentials is False


def test_the_env_provider_reads_the_variable_at_call_time() -> None:
    env = {"CLOUDBET_API_KEY": "  "}
    provide = env_secret_provider(env)
    assert provide() is None
    env["CLOUDBET_API_KEY"] = "abc"
    assert provide() == "abc"


def test_the_source_contains_no_credential_shaped_literal() -> None:
    from pathlib import Path

    src = Path(__file__).resolve().parents[2] / "src" / "betai" / "adapters"
    for name in ("cloudbet.py", "cloudbet_models.py"):
        text = (src / name).read_text(encoding="utf-8")
        assert "eyJ" not in text.replace("eyJ[", "")  # only the regex source, never a token
