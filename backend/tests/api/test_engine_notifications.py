"""The engine's "new pick" notification: plain copy and a link to a page the web app has.

All data is fictional DEMO data.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

from sqlalchemy import select

from apihelpers import ApiEnv
from betai.db import models as m

Make = Callable[..., ApiEnv]

ROUTES = Path(__file__).resolve().parents[3] / "apps" / "web" / "src" / "app" / "routes.tsx"


def test_new_pick_notifications_say_pick_and_link_to_the_pick_page(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        notes = s.scalars(select(m.Notification).where(m.Notification.kind == "NEW_RECOMMENDATION")).all()
        assert notes, "the DEMO seed should notify about some new picks"
        for note in notes:
            assert note.title.startswith("New pick: ")
            assert re.search(r"\. Confidence \d{1,3}/100\.", note.body), note.body
            assert not re.search(r"\btips?\b", f"{note.title} {note.body}", re.IGNORECASE)
            assert note.link is not None
            rec_id = note.link.removeprefix("/picks/")
            assert note.link == f"/picks/{rec_id}"
            assert s.get(m.Recommendation, rec_id) is not None
    # The pick page is a real route of the web app, so the link never opens "Page not found".
    # Any quote style or spacing, so a formatting-only change to routes.tsx does not fail this test.
    assert re.search(r"""path:\s*['"`]picks/:id['"`]""", ROUTES.read_text(encoding="utf-8"))
