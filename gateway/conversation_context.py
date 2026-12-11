"""Bounded current-call transcript; never fetch another user's history or saved memories.

The whole call is offered, not just its last few lines: a user asking 「我刚才问的是哪里」 needs the earlier question
even when a dozen short lines came after it. To stay within the budget the voice model's filler acknowledgements
(「好，我查一下。」「我看看。」) are left out, older assistant answers are shortened, and when the call is still too long
the oldest assistant lines go before any of the user's own words.
"""
import json
import re

MAX_CONTEXT_CHARS = 8000
MAX_CONTEXT_TURNS = 60
TURN_CHARS = 2000            # the latest turns; also the hosted agent's per-turn limit
OLDER_ASSISTANT_CHARS = 160  # assistant answers before the last two turns
FILLER_CHARS = 16
FILLER = re.compile(r"^(?:嗯|好|好的|行|可以|在)?[，,、 ]*(?:说吧|我|帮你|马上|那我|稍等)?[，,、 ]*"
                    r"(?:先|再|重新|这就|来)?(?:看看|看一下|查一下|查查|查下|找找|找一下|想想|算一下|规划一下|帮你查)?"
                    r"[^，,。.!！?？]{0,8}[。.!！]?$")
ACK_WORDS = ("看看", "看一下", "查一下", "查查", "查下", "找找", "找一下", "想想", "算一下", "规划一下", "说吧", "稍等")


def filler(turn):
    """A short acknowledgement the voice model says while the agent works; it carries no content."""
    text = turn["text"].strip()
    if turn["role"] != "assistant" or turn.get("partial") or len(text) > FILLER_CHARS:
        return False
    return any(word in text for word in ACK_WORDS) and bool(FILLER.match(text))


def fits(turns):
    return len(json.dumps(turns, ensure_ascii=False)) <= MAX_CONTEXT_CHARS


def snapshot(session, clean=lambda text: text):
    monitor = getattr(session, "monitor", None)
    if monitor is None or monitor.session is not session or monitor.user != session.user:
        return None
    turns = []
    for entry, _ in monitor.entries:
        if entry.get("role") in ("user", "assistant") and entry.get("kind") in ("speech", "typed", "reply"):
            turn = {key: entry[key] for key in ("role", "text", "interrupted") if key in entry}
            if entry["role"] == "user" and entry["kind"] == "typed":
                turn["kind"] = "typed"
            turns.append(turn)
    if monitor.heard:
        turns.append({"role": "user", "text": "".join(monitor.heard), "partial": True})
    if monitor.reply_open and monitor.reply:
        turns.append({"role": "assistant", "text": "".join(monitor.reply), "partial": True})
    kept = []
    for turn in turns:
        turn = {**turn, "text": clean(turn["text"]).strip()[:TURN_CHARS]}
        if not turn["text"] or filler(turn) or (kept and kept[-1] == turn):
            continue
        kept.append(turn)
    kept = kept[-MAX_CONTEXT_TURNS:]
    for turn in kept[:-2]:
        if turn["role"] == "assistant" and len(turn["text"]) > OLDER_ASSISTANT_CHARS:
            turn["text"] = turn["text"][:OLDER_ASSISTANT_CHARS] + "…"
    # Over budget: the oldest assistant lines go first, then the oldest lines of all; the latest turn always stays.
    while len(kept) > 1 and not fits(kept):
        older = next((i for i, t in enumerate(kept[:-1]) if t["role"] == "assistant"), 0)
        del kept[older]
    if kept and not fits(kept):
        kept[-1]["text"] = kept[-1]["text"][:MAX_CONTEXT_CHARS // 2]
    return {"session_id": f"s_{session.id}", "turns": kept} if kept else None
