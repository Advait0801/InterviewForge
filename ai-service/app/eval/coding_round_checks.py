"""
Does "Checking the answers" count checks and only checks? Short made-up chats with a known answer (D-088).

    python -m app.eval.coding_round_checks --record FILE   # the live grader, one call for each chat
    python -m app.eval.coding_round_checks --score FILE    # no model calls

`checked` in a chat is the share of its parts in which the candidate checked something the assistant gave.
The projects are invented, so nothing here is about a real round.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
from typing import Any, Dict, List

from app.interview.coding_round import MAX_GRADE, Message, chat_prompt, read_communication

CHATS_FILE = os.path.join(os.path.dirname(__file__), "fixtures", "coding_round_checks.json")
RECORDING = os.path.join(os.path.dirname(__file__), "fixtures", "coding_round_checks_recorded.json")


def load_chats() -> List[Dict[str, Any]]:
    with open(CHATS_FILE) as fh:
        return json.load(fh)


def messages(chat: Dict[str, Any]) -> List[Message]:
    roles = {"c": "user", "a": "assistant"}
    return [Message(role=roles[who], part=part, content=text) for part, who, text in chat["chat"]]


def outcome(chat: Dict[str, Any], labels: object) -> Dict[str, Any]:
    grades = read_communication(labels, messages(chat))
    got = grades["engagement"]["score"] / MAX_GRADE if grades else None
    return {"id": chat["id"], "expected": chat["checked"], "got": got, "right": got is not None and abs(got - chat["checked"]) < 0.01}


async def record(path: str) -> None:
    from app.core.observability import timed
    from app.eval.coding_assistant import HALF_PRICE, MODELS
    from app.llm import openrouter
    from app.llm.chains import coding_round_chat_chain

    openrouter.PRIVACY = {**openrouter.PRIVACY, "only": HALF_PRICE}
    model = MODELS["main"]["id"]
    chats = load_chats()
    print(f"{len(chats)} calls to {model}, estimated ${len(chats) * 0.0006:.3f}", flush=True)
    labels, spent = {}, 0.0
    for chat in chats:
        parts = [(p, "") for p in dict.fromkeys(m[0] for m in chat["chat"])]
        with timed("eval", model) as call:
            labels[chat["id"]] = await coding_round_chat_chain(model).ainvoke(chat_prompt(chat["project"], parts, messages(chat), chat["language"]))
        spent += call.cost_usd
    with open(path, "w") as fh:
        json.dump({"model": model, "labels": labels}, fh, indent=1)
    print(f"${spent:.4f}")


def score(path: str) -> int:
    with open(path) as fh:
        labels = json.load(fh)["labels"]
    rows = [outcome(c, labels[c["id"]]) for c in load_chats()]
    for row in rows:
        print(f"  {'ok  ' if row['right'] else 'MISS'} {row['id']:<44} expected {row['expected']}, got {row['got']}")
    right = sum(r["right"] for r in rows)
    print(f"{right} of {len(rows)} as expected")
    return right


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--record", metavar="FILE")
    parser.add_argument("--score", metavar="FILE")
    args = parser.parse_args()
    if args.record:
        asyncio.run(record(args.record))
    if args.record or args.score:
        score(args.score or args.record)
