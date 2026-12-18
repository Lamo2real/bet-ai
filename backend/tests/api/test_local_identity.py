"""The local stand-in for the identity function behaves like the real one (names, duplicates, rename)."""

from __future__ import annotations

from collections.abc import Callable

from apihelpers import ApiEnv

Make = Callable[..., ApiEnv]
PATH = "/v1/admin/identity/users"


def test_add_rename_and_duplicate(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.post(PATH, json={"email": " Kim@Example.test ", "name": " Kim  Example "})
    assert res.status_code == 201
    kim = res.json()
    assert kim["email"] == "kim@example.test" and kim["name"] == "Kim Example"
    dup = env.client.post(PATH, json={"email": "KIM@example.test", "name": "Kim"})
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "ALREADY_EXISTS"
    assert env.client.post(PATH, json={"email": "bad", "name": "Kim"}).status_code == 400
    assert env.client.post(PATH, json={"email": "a@b.test", "name": " "}).status_code == 400
    renamed = env.client.patch(f"{PATH}/{kim['sub']}", json={"name": "Kim Two"})
    assert renamed.status_code == 200 and renamed.json()["name"] == "Kim Two"
    names = {u["email"]: u["name"] for u in env.client.get(PATH).json()["users"]}
    assert names["kim@example.test"] == "Kim Two"
    assert env.client.patch(f"{PATH}/nobody-123", json={"name": "X"}).status_code == 404
