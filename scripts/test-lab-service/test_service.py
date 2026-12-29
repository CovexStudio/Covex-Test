"""Isolated test API checks. No TCP, DNS, external data, wallet or node."""
import copy
from contextlib import contextmanager
import importlib.util
import json
from pathlib import Path
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent


def module(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    item = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(item)
    return item


server = module("server")
EXAMPLE = json.loads((HERE / "fixtures/status.local.json").read_text())
REV = EXAMPLE["revision"]
POLICY = HERE / "policy.local.json"
POLICY_DATA = json.loads(POLICY.read_text())
HOST = "Host: test.covex.studio"


def request(path="/api/status", *headers, method="GET", host=HOST, version="1.1"):
    lines = [f"{method} {path} HTTP/{version}"]
    if host:
        lines.append(host)
    lines.extend(headers)
    return ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")


class Service(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.slot = self.root / "covex-test"
        self.slot.mkdir(mode=0o700)
        self.sock = self.slot / "service.sock"
        self.inputs = self.root / "policy.json"
        self.install()
        self.config = server.Configuration(REV, self.inputs)

    def install(self, data=None):
        staged = self.root / "next.json"
        staged.write_text(json.dumps(POLICY_DATA if data is None else data))
        staged.chmod(0o600)
        staged.replace(self.inputs)

    def decode(self, raw, expected=200):
        head, body = raw.split(b"\r\n\r\n", 1)
        self.assertEqual(int(head.split()[1]), expected, raw)
        self.assertIn(f"Content-Length: {len(body)}".encode(), head)
        self.assertIn(b"Connection: close", head)
        self.assertIn(b"Content-Type: application/json", head)
        self.assertIn(b"Cache-Control: no-store", head)
        self.assertIn(b"X-Robots-Tag: noindex, nofollow", head)
        self.assertNotIn(b"Set-Cookie", head)
        self.assertNotIn(b"Access-Control-Allow", head)
        self.assertNotIn(b"Server:", head)
        document = json.loads(body)
        if expected != 200:
            self.assertIs(document["ok"], False)
        return document

    def send(self, raw, status=200):
        return self.decode(server.dispatch(raw, self.config), status)

    def test_exact_identity_and_status(self):
        identity = {k: v for k, v in EXAMPLE.items() if k not in ("controls", "profiles", "sources")}
        for path in ("/api/health", "/api/identity"):
            for version in ("1.0", "1.1"):
                self.assertEqual(self.send(request(
                    path, "Origin: https://test.covex.studio", "Content-Length: 0",
                    "Connection: close", "Sec-Fetch-Site: same-origin", version=version)), identity)
        data = self.send(request())
        self.assertEqual(json.dumps(data, sort_keys=True), json.dumps(EXAMPLE, sort_keys=True))
        self.assertEqual(data["enabledNetworks"], ["local"])
        self.assertEqual([x["status"] for x in data["profiles"]],
                         ["ready-locally", "setup-required", "setup-required", "setup-required"])
        for row in data["profiles"]:
            self.assertIsNone(row["instance"])
            for name in ("node", "wallet", "signing", "broadcast", "proving", "settlement"):
                self.assertIs(row[name], False)

    def test_wrong_host_and_cross_site(self):
        for host in (None, "Host: covex.studio", "Host: staging.covex.studio",
                     "Host: test.covex.studio:443", "Host: test.covex.studio.invalid"):
            self.send(request(host=host), 403)
        for header in ("Origin: http://test.covex.studio", "Origin: https://covex.studio",
                       "Origin: https://staging.covex.studio", "Origin: null",
                       "Sec-Fetch-Site: same-site", "Sec-Fetch-Site: cross-site",
                       "Cookie: omitted", "Authorization: omitted", "Proxy-Authorization: omitted",
                       "X-Forwarded-Host: omitted", "Forwarded: omitted", "Upgrade: websocket",
                       "Transfer-Encoding: chunked", "Expect: 100-continue"):
            result = self.send(request("/api/status", header), 403)
            self.assertEqual(set(result), {"ok", "error"})
            self.assertNotIn("omitted", str(result))

    def test_only_three_fixed_paths(self):
        for path in ("/", "/health", "/api", "/api/", "/api/health?network=local",
                     "/api/status?", "/api/identity#x", "/api/status/", "/api//status",
                     "/api/%73tatus", "/api/other/../health", "//api/identity",
                     "https://test.covex.studio/api/identity", "/api/rpc", "/api/wallet",
                     "/api/run", "/api/reset", "/api/compile", "/api/testnet", "/ws"):
            self.send(request(path), 404)
        for verb in ("POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS", "CONNECT"):
            reply = server.dispatch(request(method=verb), self.config)
            self.assertIn(b"Allow: GET", reply)
            self.decode(reply, 405)

    def test_malformed_and_oversize_requests(self):
        for raw in (request() + b"body", request() + request(), request(version="2.0"),
                    request("/api/health", "Connection: Upgrade"),
                    request("/api/status", "host: test.covex.studio"),
                    request("/api/health", "Content-Length: 1"),
                    request("/api/health", "Content-Length: 0", "Content-Length: 0"),
                    request("/api/identity", " Accept: text/plain"),
                    request("/api/status", "Origin: null", "origin: null"),
                    request("/api/status", "User-Agent: x\nx"),
                    request().replace(b"GET", b"G\xffT"), b"", b"\r\n\r\n"):
            self.send(raw, 400)
        self.send(request("/api/identity", "User-Agent: " + "x" * server.MAX_BYTES), 431)

    def test_policy_exact_fields_and_never_grants(self):
        for field in ("signing", "broadcast", "proving"):
            for value in (True, 1, 0, "false", None):
                self.install({**POLICY_DATA, field: value})
                self.send(request(), 503)
        for change in ({"endpoint": "none"}, {"service": "live"}, {"schema": "v2"},
                       {"profiles": {}}, {"profiles": {**POLICY_DATA["profiles"], "local": {}}}):
            self.install({**POLICY_DATA, **change})
            with self.assertRaises(server.Invalid):
                server.Configuration(REV, self.inputs)
            self.send(request("/api/health"), 503)
        for bad in ({"epoch": 0}, {"epoch": True}, {"epoch": 1.0}, {"epoch": 2**31},
                    {"suspended": 1}, {"reset": "completed"}, {"reset": "ready"},
                    {"instance": "claimed"}, {"wallet": True}, {"epoch": 2}):
            state = copy.deepcopy(POLICY_DATA)
            state["profiles"]["testnet-10"].update(bad)
            self.install(state)
            self.send(request(), 503)
        self.install()
        self.assertEqual(self.send(request()), EXAMPLE)

    def test_manifest_and_revision_cannot_be_substituted(self):
        for rev in ("0" * 40, "", REV[:7], REV.upper(), REV + "0", "main", None):
            with self.assertRaises(server.Invalid):
                server.Configuration(rev, self.inputs)
        path = self.root / "manifest.json"
        with patch.object(server, "MANIFEST", path):
            self.send(request(), 503)
            for field, value in (("service", "other"), ("origin", "https://covex.studio"),
                                 ("networks", ["local"]), ("enabledNetworks", ["testnet-10"]),
                                 ("environment", "staging"), ("added", True)):
                path.write_text(json.dumps({**server.IDENTITY, field: value}))
                self.send(request("/api/identity"), 503)

    def test_malformed_policy_or_replacement_fails_closed(self):
        for raw in (b"{", b'{"a":1,"a":2}', b"\xff", b" " * (server.MAX_BYTES + 1),
                    b"[" * 1500 + b"]" * 1500, b"null", b"[]"):
            self.inputs.write_bytes(raw)
            self.assertEqual(set(self.send(request(), 503)), {"ok", "error"})
        self.inputs.write_bytes(POLICY.read_bytes().replace(
            b'"signing": false', b'"signing": true, "signing": false'))
        self.send(request(), 503)
        self.install()
        self.inputs.chmod(0o666)
        self.send(request(), 503)
        self.inputs.unlink()
        self.send(request(), 503)
        self.inputs.symlink_to(POLICY)
        self.send(request(), 503)
        self.inputs.unlink()
        self.inputs.mkdir()
        self.send(request(), 503)

    def test_emergency_pause(self):
        self.install({**POLICY_DATA, "service": "suspended"})
        self.send(request("/api/health"), 503)
        self.assertIs(self.send(request("/api/identity"))["ok"], False)
        paused = self.send(request())
        self.assertEqual(paused["profiles"][0]["status"], "ready-locally")
        self.assertEqual([p["status"] for p in paused["profiles"][1:]], ["suspended"] * 3)
        state = copy.deepcopy(POLICY_DATA)
        state["profiles"]["simnet"]["suspended"] = True
        self.install(state)
        self.assertEqual([p["status"] for p in self.send(request())["profiles"]],
                         ["ready-locally", "setup-required", "setup-required", "suspended"])
        self.install()
        self.assertEqual(self.send(request()), EXAMPLE)

    def test_reset_requires_pending_before_advance_and_prevents_reuse(self):
        for index, name in enumerate(server.TARGETS, 1):
            config = server.Configuration(REV, POLICY)
            self.install()
            config.path = self.inputs
            self.config = config
            before = self.root / "before.json"
            before.write_bytes(self.inputs.read_bytes())
            state = copy.deepcopy(POLICY_DATA)
            state["profiles"][name].update(reset="completed", epoch=2)
            self.install(state)
            self.send(request(), 503)
            with self.assertRaises(server.Invalid):
                server.Configuration(REV, self.inputs, before)
            state["profiles"][name].update(reset="pending", epoch=1)
            self.install(state)
            pending = self.send(request())
            self.assertEqual(pending["profiles"][index]["status"], "reset-pending")
            before.write_bytes(self.inputs.read_bytes())
            self.install()
            self.send(request(), 503)
            state["profiles"][name].update(reset="completed", epoch=3)
            self.install(state)
            self.send(request(), 503)
            state["profiles"][name]["epoch"] = 2
            self.install(state)
            after = self.send(request())
            self.assertEqual(after["profiles"][index]["status"], "setup-required")
            self.assertEqual(after["profiles"][index]["epoch"], 2)
            self.assertEqual(after, server.Configuration(REV, self.inputs, before).document(True))
            self.assertEqual(after["profiles"][:index], EXAMPLE["profiles"][:index])
            self.assertEqual(after["profiles"][index + 1:], EXAMPLE["profiles"][index + 1:])
            before.write_bytes(self.inputs.read_bytes())
            self.install()
            self.send(request(), 503)
            with self.assertRaises(server.Invalid):
                server.Configuration(REV, self.inputs, before)

    def test_deadline_and_budget(self):
        class Channel:
            def __init__(self):
                self.parts = iter((b"G", b"E", b"T "))

            def settimeout(self, value):
                self.timeout = value

            def recv(self, _size):
                return next(self.parts)

        channel = Channel()
        with patch.object(server.time, "monotonic", side_effect=[1.0, 1.0, 1.75, 2.01]):
            self.decode(server.receive(channel, self.config), 408)
            self.assertEqual(channel.timeout, 0.25)
        with patch.object(server.time, "monotonic", return_value=1.0) as ticks:
            budget = server.Budget()
            self.assertTrue(all(budget.allow() for _ in range(40)))
            self.assertFalse(budget.allow())
            ticks.return_value = 1.1
            self.assertTrue(budget.allow())

    def test_private_socket_only_and_safe_cleanup(self):
        for slot in (self.root / "service.sock", self.slot / "other.sock",
                     Path("covex-test/service.sock")):
            with self.assertRaises(server.Invalid), server.listener(slot):
                self.fail("unexpected socket")
        self.slot.chmod(0o755)
        with self.assertRaises(server.Invalid), server.listener(self.sock):
            self.fail("directory too open")
        self.slot.chmod(0o750)
        self.sock.write_text("untouched")
        with self.assertRaises(OSError), server.listener(self.sock):
            self.fail("replaced existing path")
        self.assertEqual(self.sock.read_text(), "untouched")
        self.sock.unlink()
        with server.listener(self.sock) as listener:
            self.assertEqual(listener.family, socket.AF_UNIX)
            self.assertEqual(stat.S_IMODE(self.sock.stat().st_mode), 0o660)
            self.sock.unlink()
            self.sock.write_text("replacement")
        self.assertEqual(self.sock.read_text(), "replacement")

    def cli(self, mode, *extra):
        return [sys.executable, "-IB", str(HERE / "server.py"), mode,
                "--revision", REV, "--policy", str(self.inputs), *extra]

    def test_check_command_and_rollout_gate(self):
        def run(*extra):
            return subprocess.run(self.cli("check", *extra), env={}, cwd=self.root,
                                  capture_output=True, timeout=3, check=False)

        checked = run("--expect-ready")
        self.assertEqual(checked.returncode, 0, checked.stderr)
        self.assertEqual(json.loads(checked.stdout), EXAMPLE)
        self.install({**POLICY_DATA, "service": "suspended"})
        self.assertEqual(run().returncode, 0)
        self.assertNotEqual(run("--expect-ready").returncode, 0)
        self.inputs.unlink()
        refused = run()
        self.assertNotEqual(refused.returncode, 0)
        self.assertNotIn(str(self.inputs).encode(), refused.stderr)
        self.assertFalse(refused.stdout)

    @contextmanager
    def isolated_process(self):
        with subprocess.Popen(self.cli("serve", "--socket", str(self.sock)), env={},
                              cwd=self.root, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            try:
                deadline = time.monotonic() + 3
                while not self.sock.is_socket():
                    if process.poll() is not None or time.monotonic() > deadline:
                        self.fail("private socket did not start")
                    time.sleep(0.01)
                yield
            finally:
                process.send_signal(signal.SIGTERM)
                try:
                    output = process.communicate(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.communicate()
                    raise
                self.assertEqual(output, (b"", b""))
                self.assertEqual(process.returncode, 0)
                self.assertFalse(self.sock.exists())

    def test_end_to_end_unix_ipc_without_ip_network(self):
        def fetch(raw, expected=200):
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as local:
                local.settimeout(2)
                local.connect(str(self.sock))
                local.sendall(raw)
                local.shutdown(socket.SHUT_WR)
                reply = b"".join(iter(lambda: local.recv(8192), b""))
                return self.decode(reply, expected)

        with self.isolated_process():
            self.assertEqual(fetch(request()), EXAMPLE)
            fetch(request("/api/health", "Origin: https://covex.studio"), 403)
            fetch(request("/api/identity", "Cookie: omitted"), 403)
            fetch(request("/api/reset", method="POST"), 405)
            fetch(request("/api/status?network=simnet"), 404)
            self.assertEqual(fetch(request("/api/identity"))["revision"], REV)
            self.install({**POLICY_DATA, "service": "suspended"})
            fetch(request("/api/health"), 503)
            self.assertIs(fetch(request())["ok"], False)
            self.inputs.unlink()
            fetch(request(), 503)
            self.install()
            self.assertEqual(fetch(request()), EXAMPLE)


if __name__ == "__main__":
    unittest.main()
