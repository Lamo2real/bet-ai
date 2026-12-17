from __future__ import annotations

from betai.providers.mapping import normalize_name, normalize_team_name


def test_normalize_name_strips_accents_case_and_punctuation() -> None:
    assert normalize_name("Müller, T.") == "muller t"
    assert normalize_name("  Ørjan   Nyland ") == "orjan nyland"
    assert normalize_name("N'Golo Kanté") == "n golo kante"


def test_normalize_team_name_drops_club_noise_words() -> None:
    assert normalize_team_name("Northvale Rovers FC") == normalize_team_name("northvale rovers")
    assert normalize_team_name("The Hillcrest AFC") == "hillcrest"
