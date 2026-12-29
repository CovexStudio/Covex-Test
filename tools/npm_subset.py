"""Derive a deterministic npm v3 lock from reviewed, exact source versions.

No registry lookups, dependency upgrades, ambient configuration or parent scripts.
The standalone tree has its own lock. Normal builds never call this module.
"""
from collections import defaultdict
import json
import re

RUNTIME = {
    "@lezer/html": "1.3.13",
    "@noble/hashes": "1.8.0",
    "acorn": "8.18.0",
    "react": "19.2.8",
    "react-dom": "19.2.8",
}
BUILD = {
    "@eslint/js": "10.0.1",
    "@playwright/test": "1.62.1",
    "@vitejs/plugin-react": "6.0.5",
    "eslint": "10.8.0",
    "eslint-plugin-react-hooks": "7.1.1",
    "eslint-plugin-react-refresh": "0.5.3",
    "globals": "17.9.0",
    "vite": "8.2.0",
    "vitest": "4.1.10",
}
META = {
    "name": "covex-test",
    "version": "0.1.0",
    "license": "MIT",
}
KEYS = set("""
    bin cpu dependencies dev engines funding hasInstallScript integrity license optional
    optionalDependencies os peerDependencies peerDependenciesMeta resolved version workspaces
""".split())
NAME = r"(?:@[a-z0-9._-]+/)?[a-z0-9][a-z0-9._-]*"


def json_bytes(obj):
    return (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode()


def package():
    return {
        **META,
        "private": True,
        "type": "module",
        "packageManager": "npm@10.9.4",
        "engines": {"node": "22.22.0", "npm": "10.9.4"},
        "scripts": {
            "build": "node test-app/build.mjs",
            "build:test-site": "node test-app/build.mjs",
            "test": "vitest run",
            "test:hosted": "node ../tools/check-hosted.mjs",
            "lint": "eslint test-app",
        },
        "dependencies": RUNTIME,
        "devDependencies": BUILD,
    }


def resolve(packages, location, name):
    """Use Node's nearest node_modules lookup on npm package locations."""
    if not re.fullmatch(NAME, name):
        raise ValueError("Invalid dependency name")
    parts = location.split("/node_modules/") if location else []
    while True:
        parent = "/node_modules/".join(parts)
        key = (parent + "/" if parent else "") + "node_modules/" + name
        if key in packages:
            return key
        if not parts:
            raise ValueError(f"Missing locked dependency {name} for {location}")
        parts.pop()


def validate(key, row):
    name = key.split("node_modules/")[-1]
    version = row.get("version")
    if not re.fullmatch(NAME, name) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?", version or ""):
        raise ValueError(f"Unreviewed package version for {name}")
    expected = f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz"
    if row.get("resolved") != expected or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", row.get("integrity", "")):
        raise ValueError(f"Missing registry pin or package integrity for {name}")
    if not set(row) <= KEYS:
        raise ValueError(f"Unreviewed package metadata for {name}")
    for field in ("dependencies", "optionalDependencies", "peerDependencies"):
        for child, constraint in row.get(field, {}).items():
            if not re.fullmatch(NAME, child) or not re.fullmatch(r"[0-9A-Za-z.*+<>=~^| _-]+", constraint):
                raise ValueError(f"Non-registry dependency in {name}")


def subset(raw):
    source = json.loads(raw)
    if source.get("lockfileVersion") != 3 or source["packages"][""].get("name") != "covex-frontend":
        raise ValueError("Expected the Covex frontend npm v3 lock")
    packages = source["packages"]
    manifest = package()
    root = {**META, **{key: manifest[key] for key in ("dependencies", "devDependencies", "engines")}}
    pending = []
    for group in (RUNTIME, BUILD):
        for name, version in group.items():
            key = resolve(packages, "", name)
            if packages[key]["version"] != version:
                raise ValueError(f"Review the changed {name} version before extraction")
            pending.append((key, group is BUILD, False))

    origins = defaultdict(set)
    while pending:
        key, dev, optional = pending.pop()
        if (dev, optional) in origins[key]:
            continue
        origins[key].add((dev, optional))
        row = packages[key]
        validate(key, row)
        for group in ("dependencies", "optionalDependencies", "peerDependencies"):
            for name in row.get(group, {}):
                if group == "peerDependencies" and row.get("peerDependenciesMeta", {}).get(name, {}).get("optional"):
                    continue
                child = resolve(packages, key, name)
                pending.append((child, dev, optional or group == "optionalDependencies"))

    result = {"": root}
    for key in sorted(origins):
        row = {k: v for k, v in packages[key].items() if k not in ("dev", "optional")}
        if all(dev for dev, _ in origins[key]):
            row["dev"] = True
        if all(optional for _, optional in origins[key]):
            row["optional"] = True
        result[key] = row
    locked = {**{k: META[k] for k in ("name", "version")}, "lockfileVersion": 3,
              "requires": True, "packages": result}
    return json_bytes(manifest), json_bytes(locked)
