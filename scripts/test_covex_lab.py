"""Release checks. See docs/protocol-lab.md for the isolated build prerequisites."""
import hashlib
import importlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import covex_lab as lab

ROOT = Path(__file__).resolve().parents[1]
PINS = {
    "messages.proto": "d94b75a4b67e7d087353869b94b79a48b503716a54be3edfc6707d344651a31e",
    "rpc.proto": "0527905aee91dd1f65615e2ab1147794d8f1a73f38f0989fafe23618a75dec06",
}


def run(args, data=b""):
    return subprocess.run(args, input=data, capture_output=True, timeout=15, check=False)


class WireTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = os.environ.get("COVEX_LAB_PROTO_DIR")
        if not source or not shutil.which("protoc"):
            raise RuntimeError("Require protoc and COVEX_LAB_PROTO_DIR from docs/protocol-lab.md")
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        for name, digest in PINS.items():
            raw = (Path(source) / name).read_bytes()
            if hashlib.sha256(raw).hexdigest() != digest:
                raise RuntimeError("Wrong RPC schema revision. Use the pinned test source.")
            (Path(folder.name) / name).write_bytes(raw)
        subprocess.run(["protoc", "--python_out=.", *PINS], cwd=folder.name, check=True, timeout=15)
        if any(name in sys.modules for name in ("rpc_pb2", "messages_pb2")):
            raise RuntimeError("Start a clean interpreter to use freshly generated bindings.")
        sys.path.insert(0, folder.name)
        try:
            cls.messages = importlib.import_module("messages_pb2")
        finally:
            sys.path.pop(0)
        for name in ("rpc_pb2", "messages_pb2"):
            cls.addClassCleanup(sys.modules.pop, name, None)

    def wire(self, target="testnet-14", request_id=71, **changes):
        item = self.messages.KaspadResponse(id=request_id)
        fields = dict(rpcApiVersion=1, rpcApiRevision=2, serverVersion="2.3.0-tn14.1",
                      networkId=target, hasUtxoIndex=True, isSynced=True, virtualDaaScore=2**53 + 1)
        fields.update(changes)
        for key, value in fields.items():
            setattr(item.getServerInfoResponse, key, value)
        return item.SerializeToString(deterministic=True)

    def test_request_equivalence_including_large_id(self):
        for number in [1, 128, 4097, 2**53 + 1, lab.MAX_ID]:
            request = self.messages.KaspadRequest(id=number)
            request.getServerInfoRequest.SetInParent()
            self.assertEqual(lab.request_bytes(number), request.SerializeToString(deterministic=True))
        for value in [False, 0, -1, 2**64]:
            with self.assertRaises(lab.RecordError):
                lab.request_bytes(value)

    def test_generated_server_info_and_default_fields(self):
        for target in lab.TARGETS:
            result = lab.inspect_response(self.wire(target), target, 71)
            self.assertEqual(result["network"], target)
            self.assertEqual(result["virtualDaaScore"], "9007199254740993")
            self.assertTrue(result["reportedSynced"])
            self.assertFalse(any(result[name] for name in ("actionAuthorized", "liveVerified", "providerConnected")))
        zero = self.wire("simnet", lab.MAX_ID, rpcApiRevision=0, isSynced=False,
                         hasUtxoIndex=False, virtualDaaScore=0)
        result = lab.inspect_response(zero, "simnet", lab.MAX_ID)
        self.assertEqual(result["requestId"], str(lab.MAX_ID))
        self.assertEqual(result["virtualDaaScore"], "0")
        self.assertFalse(result["reportedSynced"])
        self.assertFalse(result["hasUtxoIndex"])

    def test_only_exact_target_envelope_and_read_are_supported(self):
        other = self.messages.KaspadResponse(id=71)
        other.getSyncStatusResponse.isSynced = True
        error = self.messages.KaspadResponse(id=71)
        error.getServerInfoResponse.error.message = "synthetic note"
        valid = self.wire()
        changed = [
            self.wire("mainnet"), self.wire("testnet"), self.wire("testnet-10"), self.wire(request_id=72),
            self.wire(serverVersion="https://example.invalid"), self.wire(rpcApiVersion=0),
            other.SerializeToString(), error.SerializeToString(), b"", valid + b"\x00",
            valid + valid, valid[:-1], b"\xff" * 11, b"\x80\x00", b"\x01" * 8193,
            valid + lab.uint(101 << 3) + b"\x47",
        ]
        for raw in changed:
            with self.assertRaises(lab.RecordError):
                lab.inspect_response(raw, "testnet-14", 71)
        with self.assertRaises(lab.RecordError):
            lab.inspect_response(self.wire("mainnet"), "mainnet", 71)

    def test_terminal_reader_produces_only_redacted_local_evidence(self):
        cli = [sys.executable, "-IB", str(ROOT / "scripts/covex_lab.py")]
        flags = ["--target", "testnet-14", "--id", "71"]
        invocation = run([*cli, "request-hex", *flags])
        self.assertEqual(invocation.returncode, 0)
        self.assertEqual(bytes.fromhex(invocation.stdout.decode("ascii")), lab.request_bytes(71))
        read = run([*cli, "inspect-wire", *flags], self.wire())
        self.assertEqual(read.returncode, 0)
        self.assertEqual(json.loads(read.stdout), lab.inspect_response(self.wire(), "testnet-14", 71))
        bad = run([*cli, "inspect-wire", *flags], self.wire(serverVersion="synthetic untrusted note"))
        self.assertEqual(bad.returncode, 2)
        self.assertFalse(bad.stdout)
        self.assertNotIn(b"untrusted", bad.stderr)


class NativeParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tn = Path(os.environ.get("COVEX_TN14_EXEC", ROOT / "scripts/tn14-lab/target/release/covex-tn14-lab"))
        cls.toccata = Path(os.environ.get("COVEX_TOCCATA_EXEC", ROOT / "backend/toccata-engine/target/release/toccata-exec"))
        for path in (cls.tn, cls.toccata):
            if not (path.is_absolute() and path.is_file() and os.access(path, os.X_OK)):
                raise RuntimeError("Set the reviewed native binaries in docs/protocol-lab.md")

    def pair(self, public_hex, budget=1000000):
        digest = hashlib.sha256(bytes.fromhex(public_hex)).hexdigest()
        result = run([self.tn, "--budget", str(budget), "--expect-sha256", digest], public_hex.encode("ascii"))
        self.assertEqual(result.returncode, 0)
        evidence = json.loads(result.stdout)
        self.assertEqual(evidence["schema"], "covex.test.tn14.comparison.v1")
        self.assertEqual(len(evidence["runs"]), 2)
        for enabled, item in zip((False, True), evidence["runs"]):
            self.assertEqual(item["engineRevision"], lab.REVISION)
            self.assertEqual(item["flags"]["pqOpcodes"], enabled)
            self.assertEqual(item["scriptSha256"], digest)
            self.assertEqual(item["budgetScriptUnits"], str(budget))
            self.assertLessEqual(int(item["usedScriptUnits"]), budget)
        return evidence["runs"]

    def test_existing_toccata_and_tn14_common_standalone_verdicts(self):
        for raw, expected in [("51", True), ("00", False), ("5151935287", True), ("5151935387", False)]:
            old = run([self.toccata, "standalone", raw])
            self.assertEqual(old.returncode, 0 if expected else 1)
            outcomes = [item["outcome"] for item in self.pair(raw)]
            self.assertEqual(outcomes, ["accepted" if expected else "rejected"] * 2)

    def test_experimental_setting_and_budget_are_independent(self):
        off, on = self.pair("51e07551")
        self.assertEqual((off["outcome"], on["outcome"]), ("rejected", "accepted"))
        for row in self.pair("030102037675", 2):
            self.assertEqual(row["outcome"], "budget-exceeded")
            self.assertEqual(row["usedScriptUnits"], "0")
        for row in self.pair("030102037675", 3):
            self.assertEqual(row["outcome"], "accepted")
            self.assertEqual(row["usedScriptUnits"], "3")

    def test_no_report_when_input_identity_or_scope_changes(self):
        for args, raw in [(["--expect-sha256", "0" * 64], b"51"), ([], b"ac"), ([], b"02ff")]:
            result = run([self.tn, "--budget", "100", *args], raw)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(result.stdout)


if __name__ == "__main__":
    unittest.main()
