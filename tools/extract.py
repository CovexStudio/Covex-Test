#!/usr/bin/env python3
"""Refresh the isolated test tree from an explicitly selected Covex source.

The default mode compares bytes without writing. --apply requires an unmodified
previous extraction or an empty managed path. No directory copy, network calls,
Git mutations, package installs or deployment actions are performed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from npm_subset import json_bytes, subset

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "source-map.json"
FORMAT = "covex-test.source-map.v1"
LOCK = "frontend/package-lock.json"
APP = "frontend/test-app/"
SHARED = """
public/covex-chevron.svg
public/fonts/inter-400-900-latin.woff2
public/fonts/jetbrains-mono-400-700-latin.woff2
src/generated/covenant-atlas.json
src/lib/spendJson.js src/lib/kaspaScript.js src/lib/opcodePolicy.js
src/lib/opcodeScript.js src/lib/rawInstruction.js src/lib/editableSource.js
src/lib/vprogModel.js src/lib/vprogProject.js src/lib/vprogVectors.json
src/lib/treasuryExample.js src/lib/platform/codec.js
""".split()
GROUPS = {
    "": "LICENSE docs/protocol-lab.md",
    "frontend/": "eslint.config.js " + " ".join(SHARED),
    APP: """
        ElementTools.jsx TestPreview.jsx TestWalletAccess.jsx Workshop.jsx Workspace.jsx WorkspaceViews.jsx
        check-test-wallet.mjs header.test.jsx testWallet.js testWallet.test.jsx
        build.mjs catalog.js catalog.test.js check-elements.mjs check-shell.mjs check-workspace.mjs
        drafts.js drafts.test.js elementTools.css elementTools.js elementTools.test.js
        eligibility.js eligibility.test.js environment.js environment.test.js index.html
        main.jsx previewProgram.js projects.css rehearsal.js rehearsal.test.js vite.config.js workspace.css
        public/covex-test.svg public/manifest.webmanifest public/preview.html public/robots.txt
    """,
    APP + "lab/": """
        Lab.jsx Lab.test.jsx assets.js check-lab.mjs history.js inspections.test.js
        lab.css observations.js records.js releaseRules.js script.js tools.js
    """,
    APP + "lab/extra/": """
        assets.test.js check-native.mjs check-vectors.mjs history.test.js hostedTools.js
        nativeComparison.test.js testOutputs.js testOutputs.test.js
        Rules.jsx check-rules.mjs rules.css release-pins.json releaseRules.test.jsx
    """,
    "deploy/test/": """
        README.md covex-test-diagnostics.service.in covex-test-edge.service.in
        host.py local.py nginx.conf.in origin.example.json
    """,
    "scripts/": """
        covex_lab.py test_covex_lab.py test-host-check.py test-host-deploy.py test-host-local.py
        tn14-lab/Cargo.toml tn14-lab/Cargo.lock tn14-lab/README.md tn14-lab/src/main.rs
    """,
    "scripts/test-lab-service/": """
        README.md diagnose.py fixtures/status.local.json manifest.json policy.local.json
        server.py test_diagnostics.py test_service.py
    """,
}
SOURCES = tuple(sorted(base + name for base, names in GROUPS.items() for name in names.split()))
GENERATED = ("frontend/package.json", LOCK)
FACES = {
    "frontend/public/fonts/inter-400-900-latin.woff2":
        "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62",
    "frontend/public/fonts/jetbrains-mono-400-700-latin.woff2":
        "83c005d49d8a6a50474c73a5a36ac0468076e9c4a29da7bdb14995d80560a5be",
}
NOTICES = {
    "licenses/Inter-OFL.txt":
        "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a",
    "licenses/JetBrainsMono-OFL.txt":
        "b2fe5e8987594e9ffd1d2ca52a2f5d73eb8335243893c5d6254b5ad69269591d",
}
OFFLINE_ONLY = (
    "uses only fragment navigation for the separate local file",
    "keeps test profiles out of the local mainnet reader",
)
HOSTED_REQUIRED = (
    "exposes five hosted tools without the standalone inventory reader or automatic analysis",
    "offers the standalone comparison field only for local and Testnet 14 review",
    "imports the release-helper flag vector, binds the generated command and rejects instructions outside that profile",
)
CONFIDENTIAL = re.compile(
    rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|https?://[^\s/:@]+:[^\s/@]+@|"
    rb"(?:gh[pousr]_[a-zA-Z0-9]{32,}|github_pat_[a-zA-Z0-9_]{36,}|AKIA[A-Z0-9]{16})"
)


def need(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(root, name, optional=False):
    """Fixed names only. Avoid special files, links and changes during reads."""
    path = root / name
    for parent in path.relative_to(root).parents:
        folder = root / parent
        if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
            raise ValueError(f"Unexpected directory for {name}")
    try:
        info = path.lstat()
    except FileNotFoundError:
        if optional:
            return None
        raise
    need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= 2 * 1024**2,
         f"Unexpected file type, size or link for {name}")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
        need(os.path.samestat(info, os.fstat(handle.fileno())), f"File changed while opening {name}")
        raw = handle.read(info.st_size + 1)
        end = os.fstat(handle.fileno())
        need(len(raw) == info.st_size == end.st_size and end.st_mtime_ns == info.st_mtime_ns, f"Source changed {name}")
    return raw


def once(text, before, after):
    need(text.count(before) == 1, "Source or guide changed. Review the extraction rule before refreshing.")
    return text.replace(before, after)


def hosted_tests(source):
    """Keep the upstream hosted checks verbatim. Exclude only the two named
    standalone-file tests and their reader import. Never create skipped tests.
    """
    header = "import { inspectInventory, inventoryTool } from './offline/inventory.js'\n"
    text = once(source, header, "")
    tests = list(re.finditer(r"(?m)^it\('([^'\n]+)', \(\) => \{\n", text))
    names = [item.group(1) for item in tests]
    for name in (*HOSTED_REQUIRED, *OFFLINE_ONLY):
        need(names.count(name) == 1, "Required Lab test changed or missing: " + name)
    for match in reversed(tests):
        if match.group(1) not in OFFLINE_ONLY:
            continue
        end = re.search(r"(?m)^\}\)\n\n?", text[match.end():])
        need(end is not None, "Missing Lab test terminator")
        body = text[match.end():match.end() + end.start()]
        need("inventoryTool" in body and "\nit(" not in body, "Review the standalone Lab test split")
        text = text[:match.start()] + text[match.end() + end.end():]
    need(not any(word in text for word in ("inventoryTool", "inspectInventory", "./offline/")),
         "Unexpected dependency on the separate offline distribution")
    return text


def host_guide(text):
    upstream = "https://github.com/CovexStudio/Covex/blob/main/"
    text = once(text, "The usual `npm run build` still builds the production frontend separately.",
                "Both build commands in this repository produce only the test frontend.").replace(
        "(../../docs/deployment.md)", "(" + upstream + "docs/deployment.md)").replace(
        "(../STAGING.md)", "(" + upstream + "deploy/STAGING.md)").replace(
        "\nnpm ci\n", "\nnpm ci --ignore-scripts --no-audit --fund=false\n")
    text = once(text, "prepare separate `frontend/dist` and `frontend/dist-test` directories.",
                "build `frontend/dist-test` here and set `PROD_DIST` to an independent, "
                "read-only Covex artifact outside this repository.")
    text = once(text, "\nexport OUTPUT\n", "\nexport OUTPUT PROD_DIST\n")
    return once(text, '--production-dist "$PWD/dist"', '--production-dist "$PROD_DIST"')


def protocol_guide(text):
    text = once(text, "The Test Covex **Lab** and separate **Covex Offline Lab** inspect",
                "The Covex Test **Lab** inspects")
    text = once(text, "[reference contract in this tree](../frontend/src/lib/fixtures/kcc20/KCC20.sil)",
                "[Covex reference contract](https://github.com/CovexStudio/Covex/blob/main/frontend/src/lib/fixtures/kcc20/KCC20.sil)")
    text = once(text, "\n\nA disabled or unconfigured network",
                "\n| `/lab#outputs` | Compare the entries in a [public test report](outputs.md) | No balance or permission to spend |"
                "\n\nA disabled or unconfigured network")
    start = text.index("## Build a separate offline file")
    end = text.index("## Reproduce the checks", start)
    text = text[:start] + text[end:]
    text = once(text, "cargo build --manifest-path backend/toccata-engine/Cargo.toml --release --locked --offline --bin toccata-exec\n"
                'export COVEX_TOCCATA_EXEC="$PWD/backend/toccata-engine/target/release/toccata-exec"',
                '# Supply the independently built Toccata executable for the cross-engine release check.\n'
                ': "${COVEX_TOCCATA_EXEC:?Set the absolute path to the reviewed Toccata executable}"\n'
                'export COVEX_TOCCATA_EXEC')
    text = once(text, "npm test -- --maxWorkers=1 test-app/lab inventoryReview ActivityInventory\n"
                "node_modules/.bin/eslint test-app/lab scripts/build-offline-lab.mjs",
                'npm run test:hosted\nnpm run lint\nnode test-app/lab/extra/check-native.mjs "$COVEX_TN14_EXEC"')
    return once(text, 'node test-app/lab/offline/check-offline.mjs Covex-Protocol-Lab.html "$EVIDENCE/offline"\n',
                '').replace("Both commands refuse", "The command refuses")


def prepare(source):
    need(source.is_dir() and source != ROOT and not source.is_relative_to(ROOT) and not ROOT.is_relative_to(source),
         "Select an independent source checkout")
    for folder in (APP, APP + "lab/", APP + "lab/extra/"):
        need(not (source / folder).is_symlink(), "Unexpected test source link")
        for path in (source / folder).iterdir():
            if re.search(r"\.(?:spec|test)\.[jt]sx?$", path.name):
                need(folder + path.name in SOURCES, f"Unreviewed hosted suite {path.name}")
    files = {path: read(source, path) for path in SOURCES}
    for path, digest in FACES.items():
        need(sha(files[path]) == digest, f"Review the changed font and its notice before copying {path}")
    guards = files[APP + "vite.config.js"].decode()
    approved = guards.split("const shared = new Set([", 1)[-1].split("])", 1)[0]
    need(set(re.findall(r"'([^']+)'", approved)) == set(SHARED),
         "The build's reviewed shared-source set has changed")
    for path in files:
        if not path.endswith(".woff2"):
            files[path].decode("utf-8")
            need(b"\0" not in files[path] and not CONFIDENTIAL.search(files[path]), f"Restricted material in {path}")
    files[APP + "lab/Lab.test.jsx"] = hosted_tests(files[APP + "lab/Lab.test.jsx"].decode()).encode()
    files["deploy/test/README.md"] = host_guide(files["deploy/test/README.md"].decode()).encode()
    files["docs/protocol-lab.md"] = protocol_guide(files["docs/protocol-lab.md"].decode()).encode()
    files["frontend/package.json"], files[LOCK] = subset(read(source, LOCK))
    return files


def manifest(files):
    return json_bytes({
        "format": FORMAT,
        "source": "CovexStudio/Covex",
        "excludedOfflineCases": list(OFFLINE_ONLY),
        "files": {name: sha(raw) for name, raw in sorted(files.items())},
    })


def current(root):
    raw = read(root, MANIFEST, optional=True)
    if raw is None:
        return {}, None
    data = json.loads(raw)
    need(data.get("format") == FORMAT and set(data["files"]) == set(SOURCES + GENERATED),
         "Unexpected source map. Review changes in the permitted file list first.")
    return data["files"], raw


def install(root, name, raw, original):
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
        staged = Path(handle.name)
    try:
        need(read(root, name, optional=True) == original, f"Concurrent edit to {name}")
        if original is None:
            os.link(staged, target)
        else:
            os.replace(staged, target)
    finally:
        staged.unlink(missing_ok=True)


def extract(source, root, apply=False):
    verify_notices(root)
    files = prepare(source)
    previous, meta = current(root)
    changes = {}
    for name, content in files.items():
        before = read(root, name, optional=True)
        if before == content:
            continue
        need((before is None and name not in previous) or
             (before is not None and sha(before) == previous.get(name)),
             f"Preserving an independent destination change to {name}")
        changes[name] = before
    mapped = manifest(files)
    if not apply and (changes or mapped != meta):
        names = ", ".join(sorted(changes)) or MANIFEST
        raise ValueError(f"Compare these files before refreshing the standalone copy. {names}")
    if apply and (changes or mapped != meta):
        need(prepare(source) == files, "Source changed during extraction")
        for name, original in changes.items():
            install(root, name, files[name], original)
            print(f"Refreshed {name}")
        if mapped != meta:
            install(root, MANIFEST, mapped, meta)
    verify(root)
    return len(changes)


def verify_notices(root):
    for path, digest in NOTICES.items():
        need(sha(read(root, path)) == digest, f"Unrecognized font notice {path}")


def verify(root):
    verify_notices(root)
    previous, meta = current(root)
    need(meta, "No test source map found")
    files = {path: read(root, path) for path in previous}
    need(manifest(files) == meta, "Test source map does not match local files")
    for path, digest in FACES.items():
        need(sha(files[path]) == digest, f"Unrecognized font {path}")
    print(f"Verified {len(files)} managed files with source map {sha(meta)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, help="Local Covex checkout")
    parser.add_argument("--apply", action="store_true", help="Refresh unmodified managed files")
    args = parser.parse_args()
    if args.source:
        count = extract(args.source.resolve(strict=True), ROOT, args.apply)
        print(f"Refreshed {count} files" if args.apply else "Matches the selected Covex sources")
    else:
        if args.apply:
            parser.error("--apply requires --source")
        verify(ROOT)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError) as error:
        raise SystemExit(f"Source check stopped. {error}") from None
