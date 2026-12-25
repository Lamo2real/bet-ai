"""A currency change is refused while the practice wallet uses another currency, and settings outside
the documented bounds are refused with a plain 400."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select, update

from apihelpers import Make, accept, awaiting_tips
from betai.core.schemas import Settings
from betai.core.settings import default_settings
from betai.db import models as m
from betai.services.bets import paper_wallet


def test_changing_the_currency_is_refused_while_a_wallet_in_another_currency_exists(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    res = env.client.patch("/v1/settings", json={"money": {"currency": "USD"}})
    assert res.status_code == 400
    body = res.json()["error"]
    assert body["code"] == "VALIDATION_ERROR"
    assert "practice wallet" in body["message"] and "EUR" in body["message"]
    assert env.client.get("/v1/settings").json()["money"]["currency"] == "EUR"


def test_setting_the_same_currency_is_fine(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    assert env.client.patch("/v1/settings", json={"money": {"currency": "EUR"}}).status_code == 200


def test_a_currency_mismatch_at_accept_time_is_blocked_not_a_500(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    # Simulate settings that were changed before the guard existed (or directly in the database).
    wire = default_settings().model_dump(by_alias=True, mode="json")
    wire["money"]["currency"] = "USD"
    with env.session() as s:
        s.execute(update(m.UserSettings).values(settings=wire))
        s.commit()
        assert paper_wallet(s, "local-user") is not None
    status, out = accept(env, rec)
    assert status == 200, out
    assert out["outcome"] == "BLOCKED" and out["code"] == "CURRENCY_MISMATCH"
    assert "EUR" in out["reason"] and "USD" in out["reason"]


BAD_PATCHES: list[dict[str, Any]] = [
    {"money": {"limits": {"maxStakePerBet": "-5"}}},
    {"money": {"limits": {"maxOpenExposure": "-0.01"}}},
    {"money": {"limits": {"maxDailyLoss": "-1"}}},
    {"money": {"stake": {"fixedAmount": "-3.00"}}},
    {"money": {"stake": {"percentOfBankroll": "-1"}}},
    {"money": {"stake": {"percentOfBankroll": "100.01"}}},
    {"money": {"stake": {"kellyFraction": "1.5"}}},
    {"money": {"limits": {"maxStakePerBet": "99999999999999999999.12345678"}}},
    {"money": {"stake": {"fixedAmount": "1000000.01"}}},
    {"money": {"Mode": "LIVE"}},
    {"money": {"limits": {"maxStake": "5"}}},
    {"picks": {"minConfidnce": 70}},
    {"extra": {"x": 1}},
    {"alerts": {"channels": {"sms": {"enabled": True}}}},
]


@pytest.mark.parametrize("patch", BAD_PATCHES, ids=[str(i) for i in range(len(BAD_PATCHES))])
def test_nonsense_settings_are_refused_with_a_plain_400_and_nothing_changes(
    env_factory: Make, patch: dict[str, Any]
) -> None:
    env = env_factory(seeded=True)
    before = env.client.get("/v1/settings").json()
    res = env.client.patch("/v1/settings", json=patch)
    assert res.status_code == 400, res.text
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"
    assert env.client.get("/v1/settings").json() == before


def test_limits_at_the_documented_bounds_are_accepted(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    ok = {
        "money": {
            "limits": {"maxStakePerBet": "0", "maxOpenExposure": "1000000.00", "maxDailyLoss": "0.00"},
            "stake": {"fixedAmount": "0.00"},
        }
    }
    assert env.client.patch("/v1/settings", json=ok).status_code == 200


def test_the_core_models_reject_unknown_keys_and_negative_money() -> None:
    wire = default_settings().model_dump(by_alias=True, mode="json")
    Settings.model_validate(wire)
    with pytest.raises(ValueError):
        Settings.model_validate({**wire, "extra": 1})
    wire["money"]["limits"]["maxStakePerBet"] = "-1"
    with pytest.raises(ValueError):
        Settings.model_validate(wire)


def test_the_meta_defaults_still_round_trip(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    meta = env.client.get("/v1/meta").json()
    defaults = meta.get("defaultSettings") or meta.get("settings")
    if defaults is not None:
        assert Settings.model_validate(defaults) == default_settings()
    assert env.client.patch("/v1/settings", json=env.client.get("/v1/settings").json()).status_code == 200


@pytest.mark.parametrize("zone", ["Mars/Olympus", "", "Europe", "../etc/passwd", "europe/stockholm"])
def test_an_unknown_time_zone_is_refused_and_nothing_changes(env_factory: Make, zone: str) -> None:
    env = env_factory()
    before = env.client.get("/v1/settings").json()
    res = env.client.patch("/v1/settings", json={"appearance": {"timeZone": zone}})
    assert res.status_code == 400, res.text
    error = res.json()["error"]
    assert error["code"] == "VALIDATION_ERROR" and "time zone" in error["message"]
    assert env.client.get("/v1/settings").json() == before


def _web_fallback_zones() -> list[str]:
    root = Path(__file__).resolve().parents[3]
    source = (root / "apps/web/src/components/settings/TimeZonePicker.tsx").read_text()
    block = source.split("const FALLBACK_ZONES = [", 1)[1].split("];", 1)[0]
    return re.findall(r"'([^']+)'", block)


def test_the_zones_the_web_app_offers_are_accepted(env_factory: Make) -> None:
    env = env_factory()
    # The fallback list, and older names that browsers still report from Intl.supportedValuesOf.
    zones = _web_fallback_zones()
    assert "UTC" in zones and len(zones) > 20
    for zone in [*zones, "Asia/Calcutta", "Europe/Kiev", "America/Godthab", "Asia/Katmandu"]:
        res = env.client.patch("/v1/settings", json={"appearance": {"timeZone": zone}})
        assert res.status_code == 200, (zone, res.text)
        ZoneInfo(zone)


def test_an_odd_stored_time_zone_still_loads_and_does_not_block_other_changes(env_factory: Make) -> None:
    env = env_factory()
    env.client.get("/v1/settings")
    wire = default_settings().model_dump(by_alias=True, mode="json")
    wire["appearance"]["timeZone"] = "Mars/Olympus"
    with env.session() as s:
        s.execute(update(m.UserSettings).values(settings=wire))
        s.commit()
    assert env.client.get("/v1/settings").json()["appearance"]["timeZone"] == "Mars/Olympus"
    # Another field, and the same odd value sent back unchanged, are both fine.
    patch = {"appearance": {"timeZone": "Mars/Olympus", "textScale": 130}}
    res = env.client.patch("/v1/settings", json=patch)
    assert res.status_code == 200, res.text
    assert res.json()["money"]["globalStop"] is False


def test_the_audit_trail_never_holds_where_alerts_are_sent(env_factory: Make) -> None:
    env = env_factory()

    def send(address: str | None, chat_id: str | None) -> None:
        channels = {"email": {"address": address}, "telegram": {"chatId": chat_id}}
        res = env.client.patch("/v1/settings", json={"alerts": {"channels": channels}})
        assert res.status_code == 200, res.text

    send("someone@example.test", "123456789")
    # The settings themselves keep the values: only the audit copy is redacted.
    stored = env.client.get("/v1/settings").json()["alerts"]["channels"]
    assert (stored["email"]["address"], stored["telegram"]["chatId"]) == ("someone@example.test", "123456789")
    send(None, None)
    with env.session() as s:
        events = s.scalars(select(m.AuditEvent).where(m.AuditEvent.action == "SETTINGS_UPDATED")).all()
        logged = [e.data["patch"]["alerts"]["channels"] for e in events]
    assert {"email": {"address": "changed"}, "telegram": {"chatId": "changed"}} in logged
    assert {"email": {"address": None}, "telegram": {"chatId": None}} in logged
    assert len(logged) == 2
