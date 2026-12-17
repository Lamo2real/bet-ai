"""Safety: Cloudbet is reachable for READS only. Submit is unreachable from the registry. No network."""

from __future__ import annotations

import itertools
import re
from pathlib import Path
from typing import get_args

import pytest

from betai.adapters import READ_CAPABILITIES, AdapterRegistry, default_adapters
from betai.adapters.cloudbet import (
    CloudbetAdapter,
    CloudbetReadAdapter,
    CloudbetReadClient,
    CloudbetTradingClient,
    cloudbet_read_from_env,
)
from betai.core.schemas import Capability, ExecutionMode
from support.cloudbet import KEY, make_client
from support.http import json_response

SRC = Path(__file__).resolve().parents[2] / "src" / "betai"
NAMES = ["Cloudbet", "cloudbet", " CLOUDBET ", "Cloudbet Sportsbook", "DemoBook Alpha", ""]


def registries() -> list[AdapterRegistry]:
    client, _, _ = make_client(lambda r: json_response({}))
    return [
        AdapterRegistry(),
        AdapterRegistry(cloudbet_read=CloudbetReadAdapter(client)),
        default_adapters(),
        default_adapters(cloudbet_read=cloudbet_read_from_env({"CLOUDBET_API_KEY": KEY})),
    ]


def test_the_registry_never_returns_a_cloudbet_adapter_for_submit() -> None:
    for reg, name, mode in itertools.product(registries(), NAMES, get_args(ExecutionMode)):
        adapter = reg.for_mode(mode, name)
        assert not isinstance(adapter, CloudbetAdapter)
        if mode == "LIVE":
            assert adapter is None  # LIVE has no adapter at all
        else:
            assert adapter is not None and adapter.key == "paper"


def test_placement_capability_never_maps_to_any_adapter() -> None:
    for reg, name in itertools.product(registries(), NAMES):
        assert reg.for_read(name, "BET_PLACEMENT") is None


def test_read_capabilities_return_a_read_only_adapter_without_submit() -> None:
    reg = registries()[3]  # built from the environment: a plain read client, as in production
    for cap in READ_CAPABILITIES:
        adapter = reg.for_read("Cloudbet", cap)
        assert isinstance(adapter, CloudbetReadAdapter)
        assert not isinstance(adapter, CloudbetAdapter)
        assert not hasattr(adapter, "submit") and not hasattr(adapter, "place_straight")
        assert not hasattr(adapter._client, "place_straight")  # noqa: SLF001


def test_the_read_client_cannot_place_a_bet() -> None:
    assert not hasattr(CloudbetReadClient, "place_straight")
    assert hasattr(CloudbetTradingClient, "place_straight")


def test_only_read_capabilities_are_in_the_registry_set() -> None:
    assert "BET_PLACEMENT" not in READ_CAPABILITIES
    assert set(get_args(Capability)) - READ_CAPABILITIES == {"BET_PLACEMENT"}


def test_the_default_registry_without_a_key_reports_pending_credentials() -> None:
    adapter = default_adapters().for_read("Cloudbet", "BALANCE")
    assert adapter is not None
    assert adapter.account_view("USDT").connection == "PENDING_CREDENTIALS"


def test_capabilities_are_honest_nothing_is_supported() -> None:
    client_with, _, _ = make_client(lambda r: json_response({}))
    client_without, _, _ = make_client(lambda r: json_response({}), key=None)
    for adapter in (
        CloudbetAdapter(client_with),
        CloudbetAdapter(client_without),
        CloudbetReadAdapter(client_with),
        CloudbetReadAdapter(client_without),
    ):
        assert "SUPPORTED" not in adapter.capabilities.values()
    assert set(CloudbetAdapter(client_with).capabilities.values()) == {"UNVERIFIED"}
    assert set(CloudbetAdapter(client_without).capabilities.values()) == {"PENDING_CREDENTIALS"}
    # The read-only registration states plainly that this app cannot place bets through it.
    assert CloudbetReadAdapter(client_with).capabilities["BET_PLACEMENT"] == "NOT_SUPPORTED"
    assert CloudbetReadAdapter(client_without).capabilities["ODDS_FEED"] == "PENDING_CREDENTIALS"


def test_the_full_adapter_and_trading_client_are_constructed_nowhere_in_the_source() -> None:
    offenders = []
    for path in SRC.rglob("*.py"):
        rel = path.relative_to(SRC).as_posix()
        text = path.read_text(encoding="utf-8")
        if rel == "adapters/cloudbet.py":
            continue
        if re.search(r"\b(CloudbetAdapter|CloudbetTradingClient)\b", text):
            offenders.append(rel)
    assert offenders == []


def test_no_code_outside_the_adapter_package_places_or_names_the_place_endpoint() -> None:
    offenders = [
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if "adapters/" not in path.relative_to(SRC).as_posix()
        and re.search(r"place_straight|bets/place", path.read_text(encoding="utf-8"))
    ]
    assert offenders == []


def test_submit_is_locked_even_when_a_full_adapter_is_built_in_production_code_paths() -> None:
    client, rec, _ = make_client(lambda r: json_response({}))
    adapter = CloudbetAdapter(client)
    assert adapter._submit_armed is False  # noqa: SLF001
    assert rec.requests == []


def test_execution_modules_do_not_import_the_cloudbet_module() -> None:
    text = (SRC / "services" / "execution.py").read_text(encoding="utf-8")
    assert "cloudbet" not in text.lower()


@pytest.mark.parametrize("name", ["Cloudbet", "cloudbet"])
def test_for_mode_ignores_the_bookmaker_name(name: str) -> None:
    assert AdapterRegistry().for_mode("LIVE", name) is None
