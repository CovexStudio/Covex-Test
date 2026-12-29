"""Synthetic, intentionally non-deployable test inputs for the private diagnostic tool."""

import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("diagnose", HERE / "diagnose.py")
diagnose = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(diagnose)
REV = "a" * 40
NOW = 1_000_000
POLICY = HERE / "policy.local.json"


def data(network="testnet-10", operation="settlement-review", timestamp=NOW):
    base = {"origin": "https://test.covex.studio", "revision": REV, "operation": operation}
    chain = {"network": network, "instanceId": "1" * 64, "epoch": 1,
             "genesis": "2" * 64, "endpointId": "3" * 64}
    node = {**chain, "nodeBuild": "4" * 64, "rulesId": "5" * 64}
    review = {"schema": "covex-test-review-v1", **base, **node,
              "reviewedAt": timestamp - 3600, "validUntil": timestamp + 60,
              "wallet": None, "program": None}
    observed = {"schema": "covex-test-observation-v1", **base, "observedAt": timestamp,
                "node": {**node, "connected": True, "synced": True, "operationChecked": True},
                "wallet": None, "program": None}
    if operation in ("wallet-review", "sign-test", "broadcast-test", "settlement-review"):
        wallet = {"adapterBuild": "6" * 64, "accountEpoch": 1}
        review["wallet"] = wallet
        observed["wallet"] = {**wallet, **chain, "connected": True, "separateAccount": True,
                              "testFundsOnly": True, "operationChecked": True}
    if operation in ("guest-replay", "proof-check", "settlement-review"):
        program = {"deploymentId": "7" * 64, "guestId": "8" * 64,
                   "verifierId": "9" * 64, "laneId": "a" * 64, "covenantId": "b" * 64,
                   "commitmentId": "c" * 64}
        review["program"] = program
        observed["program"] = {**program, **chain, "historyAvailable": True,
                               "runtimeCompatible": True, "operationChecked": True}
    return review, observed


class Diagnostics(unittest.TestCase):
    def setUp(self):
        self.config = diagnose.server.Configuration(REV, POLICY)

    def verify(self, records, network="testnet-10", operation="settlement-review"):
        return diagnose.prerequisites(self.config, network, operation, *records, NOW)

    def test_exact_record_comparisons_enable_nothing(self):
        for target in ("testnet-10", "testnet-14", "simnet"):
            for action in ("node-read", "wallet-review", "sign-test", "broadcast-test",
                           "guest-replay", "proof-check", "settlement-review"):
                records = data(target, action)
                original = copy.deepcopy(records)
                self.assertIsNone(self.verify(records, target, action))
                self.assertEqual(records, original)
                self.assertEqual(self.config.document(True)["enabledNetworks"], ["local"])
                self.assertEqual(diagnose.report("records-match"), {
                    "schema": "covex-test-diagnostic-v1", "comparison": "records-match",
                    "actionAuthorized": False, "providerConnected": False, "liveVerified": False,
                })

    def test_no_generic_or_cross_network_identity(self):
        for target in ("mainnet", "testnet", "testnet-1", "testnet-14", "simnet", "", None):
            for provider in ("node", "wallet", "program"):
                records = data()
                records[1][provider]["network"] = target
                with self.assertRaises(ValueError):
                    self.verify(records)
            with self.assertRaises(ValueError):
                self.verify(data(target))
            if target not in ("simnet", "testnet-14"):
                with self.assertRaises(ValueError):
                    self.verify(data(target), target)

    def test_change_in_any_provider_field_invalidates_observation(self):
        for provider in ("node", "wallet", "program"):
            for field, value in data()[1][provider].items():
                with self.subTest(provider=provider, field=field):
                    records = data()
                    changed = 1 if type(value) is bool else 2 if type(value) is int else "d" * 64
                    records[1][provider][field] = changed
                    with self.assertRaises(ValueError):
                        self.verify(records)
                    if type(value) is bool:
                        records[1][provider][field] = False
                        with self.assertRaises(ValueError):
                            self.verify(records)
                    del records[1][provider][field]
                    with self.assertRaises(ValueError):
                        self.verify(records)

    def test_freshness_and_review_limits(self):
        for side, field, value in ((1, "observedAt", NOW - 61), (1, "observedAt", NOW + 1),
                                   (1, "observedAt", float(NOW)), (0, "reviewedAt", NOW + 1),
                                   (0, "reviewedAt", -1), (0, "validUntil", NOW),
                                   (0, "validUntil", True), (1, "revision", "d" * 40),
                                   (0, "operation", "node-read"), (0, "origin", "https://covex.studio"),
                                   (1, "origin", "https://staging.covex.studio"), (0, "epoch", True),
                                   (0, "endpointId", "unreviewed"), (1, "program", None),
                                   (1, "wallet", None), (0, "program", None), (0, "wallet", None),
                                   (1, "extraData", True), (0, "enabled", True)):
            records = data()
            records[side][field] = value
            with self.assertRaises(ValueError):
                self.verify(records)
        records = data()
        records[1]["observedAt"] = NOW - 60
        self.assertIsNone(self.verify(records))

    def test_all_tags_bound_and_no_unrequested_observers(self):
        for field in ("instanceId", "endpointId", "genesis", "nodeBuild", "rulesId"):
            for value in (None, "0" * 64, False, "unverified", "f" * 63):
                records = data(operation="node-read")
                records[0][field] = records[1]["node"][field] = value
                with self.assertRaises(ValueError):
                    self.verify(records, operation="node-read")
        for extra in ("program", "wallet"):
            records = data(operation="node-read")
            records[1][extra] = data()[1][extra]
            with self.assertRaises(ValueError):
                self.verify(records, operation="node-read")

    def test_suspension_reset_and_stale_instances(self):
        cfg = self.config.policy
        row = cfg["profiles"]["testnet-10"]
        for key, val in (("suspended", True), ("reset", "pending"), ("epoch", 2)):
            old = row[key]
            row[key] = val
            with self.assertRaises(ValueError):
                self.verify(data())
            row[key] = old
        cfg["service"] = "suspended"
        with self.assertRaises(ValueError):
            self.verify(data())

    def test_cli_reports_redacted_diagnostics(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp).resolve()
            records = data(timestamp=int(time.time()))
            review, observed = path / "review.json", path / "observation.json"
            review.write_text(json.dumps(records[0]))
            review.chmod(0o600)
            for changed in (False, True):
                if changed:
                    records[1]["node"]["endpointId"] = "e" * 64
                observed.write_text(json.dumps(records[1]))
                observed.chmod(0o600)
                result = subprocess.run(
                    [sys.executable, "-IB", str(HERE / "diagnose.py"),
                     "--policy", str(POLICY), "--network", "testnet-10",
                     "--revision", REV, "--operation", "settlement-review",
                     "--review", str(review), "--observation", str(observed)],
                    env={}, cwd=temp, capture_output=True, timeout=3, check=False)
                self.assertEqual(result.returncode, int(changed), result.stderr)
                reason = "node-identity-changed" if changed else "records-match"
                self.assertEqual(json.loads(result.stdout), diagnose.report(reason))
                self.assertNotIn(str(path).encode(), result.stdout)
                self.assertNotIn(REV.encode(), result.stdout)
                self.assertFalse(result.stderr)


if __name__ == "__main__":
    unittest.main()
