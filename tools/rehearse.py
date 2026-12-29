#!/usr/bin/env python3
"""Prove the current test build packages and serves locally, including a failed first start.

This entry point accepts no target paths, credentials or URLs. A private Linux
loopback namespace, clean repository, release build and executable nginx are required.
"""
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy/test"))
import host
import local


def git(*args):
    return subprocess.check_output(
        ["git", "--no-optional-locks", *args], cwd=ROOT, timeout=10, text=True,
    ).strip()


def main():
    host.require(len(sys.argv) == 1, "This rehearsal accepts no options")
    host.local_only()
    host.require(not git("status", "--porcelain", "--untracked-files=normal"), "Use a clean checkout")
    revision = git("rev-parse", "--verify", "HEAD")
    dist = ROOT / "frontend/dist-test"
    raw = host.pack(dist)
    checksum = host.digest(raw)
    files = host.unpack(raw, checksum, revision)
    host.require(host.pack(dist) == raw, "The release package is not reproducible")
    with local.namespace() as (root, config):
        candidate = host.plan(root, config, raw, checksum, revision, local=True)
        installation = candidate[0]
        host.require(host.state(root)["phase"] == "empty", "Planning changed the local release")
        host.activate(root, candidate, installation, None)
        with local.serving(root, config, service=False):
            host.require(host.get(config, "/api/health")[0] == 503, "The absent service appeared healthy")
            try:
                host.confirm(root, installation)
            except ValueError as error:
                if "origin policy" not in str(error):
                    raise
            else:
                raise RuntimeError("The test release unexpectedly activated without its service")
        host.require(host.state(root)["phase"] == "empty" and host.link(root) is None,
                     "Failed first activation left an active release")
        host.activate(root, candidate, installation, None)
        with local.serving(root, config):
            first = host.confirm(root, installation)
            second = host.confirm(root, installation)
            host.require(first["phase"] == second["phase"] == "verified" and
                         first["checks"] == second["checks"] and
                         host.link(root) == installation, "Local identity changed during verification")
            host.require(host.pack(dist) == raw and git("rev-parse", "--verify", "HEAD") == revision,
                         "Source changed during verification")
    print(json.dumps({
        "scope": "disposable-loopback", "revision": revision, "webArchiveSha256": checksum,
        "files": len(files), "failedFirstStartRestored": True, "localHealthPasses": 2,
        "statuses": first["checks"],
    }, sort_keys=True))


if __name__ == "__main__":
    main()
