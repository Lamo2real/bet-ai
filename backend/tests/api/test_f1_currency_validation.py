"""L1 (currency change) and L2 (settings validation) regression tests."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import update

from apihelpers import ApiEnv, accept, awaiting_tips
from betai.core.schemas import Settings
from betai.core.settings import default_settings
from betai.db import models as m
from betai.services.bets import paper_wallet

Make = Callable[..., ApiEnv]


# ---------------------------------------------------------------------------
# L1
# ---------------------------------------------------------------------------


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


# ---------------------------------------------------------------------------
# L2
# ---------------------------------------------------------------------------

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
