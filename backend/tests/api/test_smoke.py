from __future__ import annotations

from collections.abc import Callable

from apihelpers import ApiEnv


def test_health_on_empty_database(env_factory: Callable[..., ApiEnv]) -> None:
    env = env_factory()
    res = env.client.get("/v1/health")
    assert res.status_code == 200, res.text
    assert res.json()["database"] == "OK"


def test_seeded_inbox(env_factory: Callable[..., ApiEnv]) -> None:
    env = env_factory(seeded=True)
    res = env.client.get("/v1/recommendations")
    assert res.status_code == 200, res.text
    print(len(res.json()["recommendations"]))
