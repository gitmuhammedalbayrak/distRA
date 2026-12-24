"""Who comes from another city, and what they are called here.

Rights, seats, whispers and positions belong to a name. So a visitor never gets the name of somebody who lives here, nor
that of another visitor: the second "egemen" is called "egemen@ege", after the city they come from. The table `visitors`
remembers it, so that they are the same person at the next visit, with everything they have been given.
"""

from __future__ import annotations

import itertools
import re
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

from .kernel import DistraKernel

LONGEST_NAME = 60
NOWHERE = "misafir"  # the city of somebody who does not say where they come from
ALWAYS = "9999"  # later than every time in the database
REMEMBERED = 10_000  # visitors: anybody can ask to be let in, as often as they like, and must not fill the disk


def clean_name(text: object) -> str:
    """The name without what nobody sees: control characters, changes of the writing direction, spare spaces.

    Without the signs of HTML too: many pages and programs will show the name, and one of them may be careless.
    """
    if not isinstance(text, str):
        raise ValueError("Ad bir metin olmalıdır.")
    parts = ((unicodedata.category(c)[0], c) for c in unicodedata.normalize("NFKC", text[:1000]))
    visible = "".join(" " if kind == "Z" else c for kind, c in parts if kind != "C")
    name = " ".join(re.sub("[@<>]", "-", visible).split())
    if len(name) > LONGEST_NAME:
        raise ValueError(f"Ad çok uzun (en çok {LONGEST_NAME} karakter).")
    return name


def name_key(name: str) -> str:
    """The same for all spellings of one name, such as "Işık-Can", "IŞIK CAN" and "ışık can"."""
    folded = unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", name).casefold())
    return " ".join(re.split(r"[\s_-]+", folded.replace("ı", "i").replace("\u0307", ""))).strip()


def look_key(name: str) -> str:
    """The same for all names that people take for one: also for "Ayşe" and "ayse", as one writes without Turkish keys."""
    return re.sub("[\u0300-\u036f]", "", unicodedata.normalize("NFD", name_key(name)))


@contextmanager
def admission(kernel: DistraKernel, claimed: object, *, origin_land: str, traveller: str, seconds: float) -> Iterator[str]:
    """Find out the name of a visitor in this city. The body checks if they may come in; if it raises, nothing is noted.

    `traveller` is a secret of the city they come from and tells apart two cities of the same name. What the name is
    given in the next `seconds` counts as given to the visitor.
    """
    name, city = clean_name(claimed), clean_name(origin_land.split("/")[-1][:40]) or NOWHERE
    if not name:
        raise ValueError("actor gerekli")
    who = name_key(name), traveller or name_key(origin_land)
    with kernel._tx() as conn:
        known = conn.execute("SELECT actor, until FROM visitors WHERE name_key = ? AND origin = ?", who).fetchone()
        if known is not None and look_key(known["actor"]) not in _residents(conn, known["until"]):
            actor = known["actor"]
        else:
            residents = _residents(conn)
            actor = next(n for n in _possible_names(name, city) if look_key(n) not in residents and not _is_known(conn, n))
        # Nobody else gets a name with a city in it, so it can be given something while its owner is away.
        until = ALWAYS if "@" in actor else _later(seconds)
        conn.execute("INSERT OR REPLACE INTO visitors (name_key, origin, actor, actor_key, until) VALUES (?, ?, ?, ?, ?)",
                     (*who, actor, look_key(actor), until))
        # Those who came longest ago are forgotten. But nobody else must get the name of somebody who is here, may come
        # back with their token, or has rights or documents.
        conn.execute(
            """
            DELETE FROM visitors
            WHERE rowid <= (SELECT rowid FROM visitors ORDER BY rowid DESC LIMIT 1 OFFSET ?) AND (until < ? OR until = ?)
                AND actor NOT IN (SELECT actor FROM grants UNION SELECT owner FROM nodes
                                  UNION SELECT actor FROM sessions WHERE status = 'active' AND last_seen > ?)
            """, (REMEMBERED, _later(0), ALWAYS, _later(-kernel.PRESENCE_TTL_SECONDS)))
        yield actor


def stay(kernel: DistraKernel, actor: str, seconds: float) -> bool:
    """The visit goes on. False if somebody who lives here has got the name in the meantime."""
    with kernel._tx() as conn:
        known = conn.execute("SELECT until FROM visitors WHERE actor_key = ?", (look_key(actor),)).fetchone()
        if look_key(actor) in _residents(conn, known["until"] if known is not None else ""):
            return False
        conn.execute("UPDATE visitors SET until = max(until, ?) WHERE actor_key = ?", (_later(seconds), look_key(actor)))
    return True


def stranger(kernel: DistraKernel, claimed: object) -> str:
    """The name of somebody without a token in a world that is open to all: any, but not that of somebody we know."""
    name = clean_name(claimed or "")
    if not name:
        return ""
    conn = kernel._connect_readonly()
    # Nobody checks rights in such a world, so they do not matter here.
    ours = look_key(name) in _residents(conn, ALWAYS) or _is_known(conn, name)
    return f"{name}@{NOWHERE}" if ours else name


def _later(seconds: float) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat(timespec="seconds")


def _residents(conn: Any, until: str = "") -> set[str]:
    """The keys of all who live here: owners, people with rights, the AI staff, and whoever has been here in person.

    A visitor can own documents and get rights as well. Those from before `until` are the visitor's own.
    """
    names = conn.execute(
        """
        SELECT owner FROM nodes WHERE node_type != 'evrak' OR created_at > :until
        UNION SELECT actor FROM grants WHERE created_at > :until
        UNION SELECT name FROM staff_agents
        UNION SELECT actor FROM sessions WHERE actor_kind != 'visitor'
        """, {"until": until})
    return {look_key(row[0]) for row in names}


def _is_known(conn: Any, name: str) -> bool:
    return conn.execute("SELECT 1 FROM visitors WHERE actor_key = ?", (look_key(name),)).fetchone() is not None


def _possible_names(name: str, city: str) -> Iterator[str]:
    alphabets = {unicodedata.name(c, "").split(" ")[0] for c in name if c.isalpha()}
    if len(alphabets & {"LATIN", "CYRILLIC", "GREEK"}) < 2:  # with a Cyrillic "е", "egеmen" only looks like "egemen"
        yield name
    yield f"{name}@{city}"
    for number in itertools.count(2):
        yield f"{name}@{city}-{number}"
