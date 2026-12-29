#!/usr/bin/env python3
"""Read-only Covex Test diagnostics. No RPC, wallet, compiler or submission adapter."""

import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import stat
import sys
import time
from http import HTTPStatus

HERE = Path(__file__).resolve().parent
MANIFEST = HERE / "manifest.json"
HOST = "test.covex.studio"
TARGETS = ("testnet-10", "testnet-14", "simnet")
IDENTITY = {
    "schema": "covex-test-v1",
    "service": "covex-test",
    "environment": "test",
    "origin": f"https://{HOST}",
    "networks": ["local", *TARGETS],
    "defaultNetwork": "local",
    "enabledNetworks": ["local"],
}
CONTROLS = ("service", "signing", "broadcast", "proving")
ROUTES = ("/api/health", "/api/identity", "/api/status")
REASONS = {
    "local": "Local simulation runs in this browser without a wallet or node.",
    "testnet-10": "A verified Testnet 10 node and a separate test wallet are required.",
    "testnet-14": "A verified Testnet 14 node, active rule checks and a separate test wallet are required.",
    "simnet": "Configure an isolated Simnet instance and verify its reset identity first.",
}
MAX_EPOCH = 2**31 - 1
MAX_BYTES = 8192
MAX_HEADERS = 40
READ_SECONDS = 1.0


class Invalid(ValueError):
    """Configuration or data did not match the fixed contract."""


def require(condition):
    if not condition:
        raise Invalid()


def object_once(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def fields(record, names):
    require(type(record) is dict and record.keys() == set(names))


def read_json(path):
    """Read one bounded, locally reviewed file. Fail on aliases and duplicate keys."""
    require(path.is_absolute() and ".." not in path.parts)
    try:
        require(path.resolve(strict=True) == path)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            require(stat.S_ISREG(info.st_mode) and info.st_size <= MAX_BYTES)
            require(info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022)
            raw = stream.read(MAX_BYTES + 1)
            require(0 < len(raw) == info.st_size)
        return json.loads(raw.decode("utf-8"), object_pairs_hook=object_once)
    except (ValueError, RecursionError, RuntimeError, OSError) as exc:
        raise Invalid() from exc


def validate_identity(revision):
    require(type(revision) is str and re.fullmatch("[a-f0-9]{40}", revision)
            and revision != "0" * 40)
    require(read_json(MANIFEST) == IDENTITY)


def validate_policy(data):
    fields(data, ["schema", *CONTROLS, "profiles"])
    require(data["schema"] == "covex-test-policy-v1")
    require(data["service"] in ("local-only", "suspended"))
    require(all(data[name] is False for name in CONTROLS[1:]))
    fields(data["profiles"], TARGETS)
    for row in data["profiles"].values():
        fields(row, ["epoch", "suspended", "reset"])
        require(type(row["suspended"]) is bool)
        require(type(row["epoch"]) is int and 1 <= row["epoch"] <= MAX_EPOCH)
        if row["reset"] == "pending":
            require(row["epoch"] < MAX_EPOCH)
        else:
            require(row["reset"] == ("none" if row["epoch"] == 1 else "completed"))
    return data


def transition(previous, current):
    """Prevent reusing old instance records after an operator announces a reset."""
    for target in TARGETS:
        old = previous["profiles"][target]
        new = current["profiles"][target]
        if old["reset"] == "pending":
            if new["reset"] == "completed":
                require(new["epoch"] == old["epoch"] + 1)
            else:
                require(new["reset"] == "pending" and new["epoch"] == old["epoch"])
        else:
            require(new["epoch"] == old["epoch"])


def profile(target, policy):
    local = target == "local"
    row = policy["profiles"].get(target, {"epoch": 1, "reset": "none"})
    reason = REASONS[target]
    if local:
        status = "ready-locally"
    elif row["reset"] == "pending":
        status = "reset-pending"
        reason = "This network may lose data. Export editable work and reconcile prior activity separately."
    elif policy["service"] == "suspended" or row["suspended"]:
        status = "suspended"
        reason = "This test service is paused. Local editing and export remain available."
    else:
        status = "setup-required"
        if row["reset"] == "completed":
            reason = "Keep earlier records for reference only. Verify the new instance before reconnecting."
    return {
        "id": target, "mode": "local" if local else "unconfigured",
        "instance": None, "epoch": row["epoch"], "status": status, "reason": reason,
        "node": False, "wallet": False, "signing": False, "broadcast": False,
        "proving": False, "settlement": False, "reset": row["reset"],
    }


class Configuration:
    def __init__(self, revision, policy, previous=None):
        self.revision = revision
        self.path = policy
        self.policy = validate_policy(read_json(previous)) if previous is not None else None
        self.refresh()

    def refresh(self):
        validate_identity(self.revision)
        candidate = validate_policy(read_json(self.path))
        if self.policy is not None:
            transition(self.policy, candidate)
        self.policy = candidate

    def document(self, detail):
        data = {
            **IDENTITY, "revision": self.revision,
            "ok": self.policy["service"] == "local-only",
        }
        if detail:
            data.update(
                controls={key: self.policy[key] for key in CONTROLS},
                profiles=[profile(name, self.policy) for name in IDENTITY["networks"]],
                sources=["scripts/test-lab-service/manifest.json", "scripts/test-lab-service/README.md"],
            )
        return data

ALLOWED_HEADERS = {
    "host", "origin", "content-length", "connection", "accept", "accept-encoding",
    "accept-language", "cache-control", "user-agent", "pragma", "sec-fetch-site",
    "sec-fetch-mode", "sec-fetch-dest",
}


def response(code, body=None):
    if body is None:
        body = {"ok": False, "error": HTTPStatus(code).phrase}
    payload = json.dumps(body, separators=(",", ":"), allow_nan=False).encode("ascii")
    lines = [
        f"HTTP/1.1 {code} {HTTPStatus(code).phrase}",
        "Content-Type: application/json",
        f"Content-Length: {len(payload)}",
        "Cache-Control: no-store",
        "X-Content-Type-Options: nosniff",
        "X-Robots-Tag: noindex, nofollow",
        "Referrer-Policy: no-referrer",
        "Connection: close",
    ]
    if code == 405:
        lines.append("Allow: GET")
    return ("\r\n".join(lines) + "\r\n\r\n").encode("ascii") + payload


def dispatch(request, config):
    """Single exact, bodyless HTTP request from the dedicated Unix socket proxy."""
    if len(request) > MAX_BYTES:
        return response(431)
    if not request.endswith(b"\r\n\r\n"):
        return response(400)
    try:
        lines = request[:-4].decode("ascii").split("\r\n")
    except UnicodeError:
        return response(400)
    if len(lines) > MAX_HEADERS + 1 or any(not line.isprintable() for line in lines):
        return response(400)
    start = lines[0].split(" ")
    if len(start) != 3 or start[2] not in ("HTTP/1.1", "HTTP/1.0"):
        return response(400)
    method, route, _version = start
    headers = {}
    for line in lines[1:]:
        key, sep, value = line.partition(":")
        key = key.lower()
        if not sep or not re.fullmatch("[a-z0-9-]+", key) or key in headers:
            return response(400)
        if key not in ALLOWED_HEADERS:
            return response(403)
        headers[key] = value.strip(" ")
    if (headers.get("host") != HOST or
            headers.get("origin", IDENTITY["origin"]) != IDENTITY["origin"] or
            headers.get("sec-fetch-site", "none") not in ("same-origin", "none")):
        return response(403)
    if method != "GET":
        return response(405)
    if (headers.get("content-length", "0") != "0" or
            headers.get("connection", "close").lower() not in ("close", "keep-alive")):
        return response(400)
    if route not in ROUTES:
        return response(404)
    try:
        config.refresh()
    except Invalid:
        return response(503)
    document = config.document(route == "/api/status")
    code = 503 if route == "/api/health" and not document["ok"] else 200
    return response(code, document)


def receive(channel, config):
    deadline = time.monotonic() + READ_SECONDS
    data = bytearray()
    while len(data) <= MAX_BYTES:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return response(408)
        channel.settimeout(remaining)
        try:
            part = channel.recv(MAX_BYTES + 1 - len(data))
        except TimeoutError:
            return response(408)
        if not part:
            return response(400)
        data.extend(part)
        if b"\r\n\r\n" in data:
            return dispatch(data, config)
    return response(431)


class Budget:
    """Small global backstop for the edge's per-client rate limit."""
    def __init__(self):
        self.tokens = 40
        self.last = time.monotonic()

    def allow(self):
        now = time.monotonic()
        self.tokens = min(40, self.tokens + (now - self.last) * 20)
        self.last = now
        if self.tokens < 1:
            return False
        self.tokens -= 1
        return True


@contextlib.contextmanager
def listener(path):
    parent = path.parent
    require(path.is_absolute() and parent.name == "covex-test" and path.name == "service.sock")
    require(parent.resolve(strict=True) == parent)
    info = parent.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid())
    require(info.st_mode & 0o777 in (0o700, 0o750))
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        previous = os.umask(0o117)
        try:
            # bind refuses an occupied slot. Never delete an earlier service or stale file.
            server.bind(str(path))
        finally:
            os.umask(previous)
        created = path.lstat()
        try:
            require(stat.S_ISSOCK(created.st_mode) and created.st_uid == os.geteuid())
            require(created.st_mode & 0o777 == 0o660)
            server.listen(8)
            server.settimeout(0.5)
            yield server
        finally:
            with contextlib.suppress(FileNotFoundError):
                if os.path.samestat(created, path.lstat()):
                    path.unlink()


def serve(path, config):
    running = True

    def stop(_signal, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    budget = Budget()
    with listener(path) as server:
        while running:
            try:
                channel, _address = server.accept()
            except TimeoutError:
                continue
            with channel, contextlib.suppress(OSError):
                reply = receive(channel, config) if budget.allow() else response(429)
                channel.settimeout(READ_SECONDS)
                channel.sendall(reply)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    modes = parser.add_subparsers(dest="command", required=True)
    for mode in ("serve", "check"):
        sub = modes.add_parser(mode, allow_abbrev=False)
        sub.add_argument("--revision", required=True)
        sub.add_argument("--policy", type=Path, required=True)
        sub.add_argument("--previous", type=Path)
        if mode == "serve":
            sub.add_argument("--socket", type=Path, required=True)
        else:
            sub.add_argument("--expect-ready", action="store_true")
    args = parser.parse_args()
    try:
        config = Configuration(args.revision, args.policy, args.previous)
        if args.command == "check":
            document = config.document(True)
            require(not args.expect_ready or document["ok"])
            print(json.dumps(document, allow_nan=False))
        else:
            serve(args.socket, config)
    except (Invalid, OSError, RuntimeError):
        print("Covex Test refused the configuration or service socket.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
