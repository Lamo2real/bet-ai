"""H1: STOP BETTING must survive a concurrent, unrelated settings change (docs/SECURITY.md, Concurrency)."""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import select, text

from apihelpers import ApiEnv, at
from betai.core.schemas import Settings
from betai.db import models as m
from betai.services import settings as settings_service

Make = Callable[..., ApiEnv]
USER = "local-user"


def _someone_waits_on_a_lock(env: ApiEnv) -> bool:
    with env.engine.connect() as c:
        return bool(
            c.execute(
                text(
                    "select count(*) from pg_stat_activity "
                    "where datname = current_database() and wait_event_type = 'Lock'"
                )
            ).scalar_one()
        )


def _race(
    env: ApiEnv,
    monkeypatch: pytest.MonkeyPatch,
    slow_step: Callable[[Any], Any],
    stop_value: bool = True,
) -> None:
    """Run ``slow_step(session)`` in one session, pause it after it has READ the settings, and
    switch STOP BETTING in a second session meanwhile. The pause ends when the second session has
    finished or is queued on a lock (no sleeps)."""
    reached, release, stop_done = threading.Event(), threading.Event(), threading.Event()
    real_merge = settings_service.merge_settings
    real_reset = settings_service.reset_section
    errors: list[BaseException] = []

    def pause(fn: Callable[..., Settings]) -> Callable[..., Settings]:
        def wrapped(*a: Any, **k: Any) -> Settings:
            reached.set()
            assert release.wait(30)
            return fn(*a, **k)

        return wrapped

    monkeypatch.setattr(settings_service, "merge_settings", pause(real_merge))
    monkeypatch.setattr(settings_service, "reset_section", pause(real_reset))

    def slow() -> None:
        try:
            with env.factory() as s:
                slow_step(s)
        except BaseException as err:  # pragma: no cover
            errors.append(err)
            reached.set()

    def stopper() -> None:
        try:
            assert reached.wait(30)
            with env.factory() as s:
                settings_service.set_global_stop(s, USER, stop_value, at(2))
        except BaseException as err:  # pragma: no cover
            errors.append(err)
        finally:
            stop_done.set()

    t1, t2 = threading.Thread(target=slow), threading.Thread(target=stopper)
    t1.start()
    t2.start()
    assert reached.wait(30)
    while not stop_done.is_set() and not _someone_waits_on_a_lock(env):
        stop_done.wait(0.01)
    release.set()
    t1.join(60)
    t2.join(60)
    assert not errors, errors


def _stored(env: ApiEnv) -> Settings:
    with env.session() as s:
        row = s.scalars(select(m.UserSettings).where(m.UserSettings.user_id == USER)).one()
        return Settings.model_validate(row.settings)


def _audit_actions(env: ApiEnv) -> list[str]:
    with env.session() as s:
        return list(s.scalars(select(m.AuditEvent.action).order_by(m.AuditEvent.at)))


def test_a_settings_patch_cannot_switch_stop_betting_off(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    _race(
        env,
        monkeypatch,
        lambda s: settings_service.patch_settings(s, USER, {"picks": {"minConfidence": 70}}, at(1)),
    )
    stored = _stored(env)
    assert stored.money.global_stop is True
    assert stored.picks.min_confidence == 70
    assert "GLOBAL_STOP_ON" in _audit_actions(env)


def test_a_section_reset_cannot_switch_stop_betting_off(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    _race(env, monkeypatch, lambda s: settings_service.reset_settings_section(s, USER, "picks", at(1)))
    assert _stored(env).money.global_stop is True


def test_a_patch_cannot_overwrite_a_concurrent_stop_off_either(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    assert env.client.post("/v1/stop", json={"stopped": True}).status_code == 200
    _race(
        env,
        monkeypatch,
        lambda s: settings_service.patch_settings(s, USER, {"picks": {"minConfidence": 71}}, at(1)),
        stop_value=False,
    )
    assert _stored(env).money.global_stop is False
    assert _stored(env).picks.min_confidence == 71


def test_the_stop_toggle_writes_an_audit_event_in_both_directions(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    assert env.client.post("/v1/stop", json={"stopped": True}).status_code == 200
    assert env.client.post("/v1/stop", json={"stopped": False}).status_code == 200
    actions = _audit_actions(env)
    assert "GLOBAL_STOP_ON" in actions and "GLOBAL_STOP_OFF" in actions
