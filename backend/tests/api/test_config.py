"""API configuration from environment variables: safe defaults and plain-word errors."""

from __future__ import annotations

import logging

import pytest

from betai.api.config import CognitoConfig, ConfigError, load_config


def test_config_uses_safe_local_defaults() -> None:
    c = load_config({"STAGE": "local"})
    assert c.port == 4000 and c.host == "127.0.0.1"
    assert c.auth_mode == "dev" and c.web_origin == "http://localhost:5173"
    assert c.seed_demo is True and c.cognito is None and c.is_local


def test_config_refuses_dev_sign_in_unless_the_stage_is_local() -> None:
    for env in ({}, {"STAGE": "prod"}, {"STAGE": "dev", "AUTH_MODE": "dev"}, {"STAGE": "test"}):
        with pytest.raises(ConfigError, match="AUTH_MODE=dev"):
            load_config(env)


def test_config_needs_cognito_ids_when_auth_mode_is_cognito() -> None:
    with pytest.raises(ConfigError, match="COGNITO_USER_POOL_ID"):
        load_config({"AUTH_MODE": "cognito", "STAGE": "dev"})
    c = load_config(
        {
            "STAGE": "prod",
            "AUTH_MODE": "cognito",
            "COGNITO_USER_POOL_ID": "eu-north-1_example",
            "COGNITO_CLIENT_ID": "exampleclient",
            "SEED_DEMO": "false",
            "LOG_LEVEL": "INFO",
            "WEB_ORIGIN": "https://app.example.com",
        }
    )
    assert c.cognito == CognitoConfig("eu-north-1_example", "exampleclient")
    assert c.cognito.region == "eu-north-1"
    assert c.cognito.jwks_url == (
        "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_example/.well-known/jwks.json"
    )
    assert c.seed_demo is False and c.log_level_number == logging.INFO


def test_config_reports_invalid_values_in_plain_words() -> None:
    with pytest.raises(ConfigError, match="PORT"):
        load_config({"STAGE": "local", "PORT": "abc"})
    with pytest.raises(ConfigError, match="WEB_ORIGIN"):
        load_config({"STAGE": "local", "WEB_ORIGIN": "not a url"})
    with pytest.raises(ConfigError, match="SEED_DEMO"):
        load_config({"STAGE": "local", "SEED_DEMO": "maybe"})
    with pytest.raises(ConfigError, match="LOG_LEVEL"):
        load_config({"STAGE": "local", "LOG_LEVEL": "loud"})
    with pytest.raises(ConfigError, match="AUTH_MODE"):
        load_config({"STAGE": "local", "AUTH_MODE": "basic"})


@pytest.mark.parametrize(
    ("raw", "level"),
    [("warning", logging.WARNING), ("DEBUG", logging.DEBUG), ("Critical", logging.CRITICAL), ("off", None)],
)
def test_config_takes_python_log_level_names_and_off(raw: str, level: int | None) -> None:
    c = load_config({"STAGE": "local", "LOG_LEVEL": raw})
    if level is None:
        assert c.log_level_number > logging.CRITICAL  # nothing from the betai loggers
    else:
        assert c.log_level_number == level


def test_config_explains_the_log_level_names() -> None:
    with pytest.raises(ConfigError, match="critical, error, warning, info, debug or off"):
        load_config({"STAGE": "local", "LOG_LEVEL": "trace"})


def test_config_refuses_a_user_pool_id_without_a_region() -> None:
    with pytest.raises(ConfigError, match="holds the region"):
        load_config(
            {"STAGE": "dev", "AUTH_MODE": "cognito", "COGNITO_USER_POOL_ID": "x", "COGNITO_CLIENT_ID": "c"}
        )
