"""Tiny example application plugin."""


def run(context, payload):
    query = str(payload.get("query", ""))
    return {"actor": context.actor, "matches": context.search(query)}
