#!/usr/bin/env python3
"""Compare reviewed test prerequisites with a redacted capture. Never authorizes an action."""

import argparse
import importlib.util
import json
from pathlib import Path
import re
import sys
import time

# Only this adjacent module. The diagnostics CLI is not a deployed service dependency.
_spec = importlib.util.spec_from_file_location("server", Path(__file__).resolve().with_name("server.py"))
server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(server)

OPERATIONS = {
    "node-read": (),
    "wallet-review": ("wallet",),
    "sign-test": ("wallet",),
    "broadcast-test": ("wallet",),
    "guest-replay": ("program",),
    "proof-check": ("program",),
    "settlement-review": ("wallet", "program"),
}
BASE = ("origin", "revision", "operation")
CHAIN = ("network", "instanceId", "genesis", "epoch", "endpointId")
NODE = (*CHAIN, "nodeBuild", "rulesId")
WALLET = ("adapterBuild", "accountEpoch")
PROGRAM = ("deploymentId", "guestId", "verifierId", "laneId", "covenantId", "commitmentId")
MAX_AGE = 60


class Mismatch(ValueError):
    """Fixed diagnostic codes only. Do not copy observation fields into the result."""


def check(condition, failure):
    if not condition:
        raise Mismatch(failure)


def same_shape(record, names, problem):
    check(type(record) is dict and record.keys() == set(names), problem)


def tag(value):
    return type(value) is str and bool(re.fullmatch("[a-f0-9]{64}", value)) and value != "0" * 64


def matches(actual, expected, keys, failure):
    for name in keys:
        check(type(actual[name]) is type(expected[name]) and actual[name] == expected[name], failure)


def prerequisites(config, target, operation, review, capture, now):
    """Diagnose explicit operation, release, epoch, provider and observation bindings."""
    check(target in server.TARGETS and operation in OPERATIONS, "target-not-supported")
    row = config.policy["profiles"][target]
    check(config.policy["service"] == "local-only" and not row["suspended"], "suspended")
    check(row["reset"] != "pending", "reset-pending")
    same_shape(review, ("schema", *BASE, *NODE, "reviewedAt", "validUntil", "wallet", "program"),
               "review-format")
    same_shape(capture, ("schema", *BASE, "observedAt", "node", "wallet", "program"),
               "observation-format")
    check(review["schema"] == "covex-test-review-v1", "review-format")
    check(capture["schema"] == "covex-test-observation-v1", "observation-format")
    check(review["origin"] == server.IDENTITY["origin"] and
          review["operation"] == operation and review["revision"] == config.revision, "wrong-build-or-operation")
    matches(capture, review, BASE, "wrong-build-or-operation")
    check(review["network"] == target and type(review["epoch"]) is int and
          review["epoch"] == row["epoch"], "wrong-network-or-epoch")
    check(all(tag(review[name]) for name in NODE if name not in ("network", "epoch")), "unbound-node")
    issued, expires, observed = review["reviewedAt"], review["validUntil"], capture["observedAt"]
    check(all(type(mark) is int and mark > 0 for mark in (issued, expires, observed, now)),
          "malformed-time")
    check(issued <= observed <= now < expires, "outside-review-window")
    check(now - observed <= MAX_AGE, "stale-observation")
    node = capture["node"]
    same_shape(node, (*NODE, "connected", "synced", "operationChecked"), "node-format")
    matches(node, review, NODE, "node-identity-changed")
    check(node["connected"] is True and node["synced"] is True, "node-not-ready")
    check(node["operationChecked"] is True, "node-operation-unchecked")

    if "wallet" in OPERATIONS[operation]:
        reviewed, wallet = review["wallet"], capture["wallet"]
        same_shape(reviewed, WALLET, "wallet-reference-required")
        check(tag(reviewed["adapterBuild"]) and type(reviewed["accountEpoch"]) is int and
              1 <= reviewed["accountEpoch"] <= server.MAX_EPOCH, "wallet-reference-required")
        flags = ("connected", "separateAccount", "testFundsOnly", "operationChecked")
        same_shape(wallet, (*WALLET, *CHAIN, *flags), "wallet-format")
        matches(wallet, review, CHAIN, "wallet-network-changed")
        matches(wallet, reviewed, WALLET, "wallet-context-changed")
        check(all(wallet[k] is True for k in flags), "wallet-not-ready")
    else:
        check(review["wallet"] is None and capture["wallet"] is None, "unexpected-wallet")

    if "program" in OPERATIONS[operation]:
        reviewed, app = review["program"], capture["program"]
        same_shape(reviewed, PROGRAM, "program-reference-required")
        check(all(tag(reviewed[k]) for k in PROGRAM), "program-reference-required")
        flags = ("historyAvailable", "runtimeCompatible", "operationChecked")
        same_shape(app, (*PROGRAM, *CHAIN, *flags), "program-format")
        matches(app, review, CHAIN, "program-network-changed")
        matches(app, reviewed, PROGRAM, "program-context-changed")
        check(all(app[k] is True for k in flags), "program-unavailable")
    else:
        check(review["program"] is None and capture["program"] is None, "unexpected-program")


def report(reason):
    # A matching capture is not an authenticated provider, a live result or authorization.
    return {
        "schema": "covex-test-diagnostic-v1",
        "comparison": reason,
        "actionAuthorized": False,
        "providerConnected": False,
        "liveVerified": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--network", choices=server.TARGETS, required=True)
    parser.add_argument("--operation", choices=tuple(OPERATIONS), required=True)
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--observation", type=Path, required=True)
    args = parser.parse_args()
    try:
        config = server.Configuration(args.revision, args.policy, args.previous)
        review, observed = server.read_json(args.review), server.read_json(args.observation)
        prerequisites(config, args.network, args.operation, review, observed, int(time.time()))
    except server.Invalid:
        reason = "invalid-configuration-or-file"
    except Mismatch as exc:
        reason = str(exc)
    else:
        reason = "records-match"
    print(json.dumps(report(reason), separators=(",", ":")))
    return 0 if reason == "records-match" else 1


if __name__ == "__main__":
    sys.exit(main())
