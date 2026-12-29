"""Offline boundary tests for the standalone source importer."""
from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import patch

import extract
import npm_subset


class ExtractionTests(unittest.TestCase):
    def setUp(self):
        tree = tempfile.TemporaryDirectory()
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name) / "standalone"
        self.root.mkdir()
        for name in extract.NOTICES:
            dest = self.root / name
            dest.parent.mkdir(exist_ok=True)
            dest.write_bytes(extract.read(extract.ROOT, name))
        self.files = {name: extract.read(extract.ROOT, name) for name in extract.SOURCES + extract.GENERATED}

    def refresh(self):
        with patch.object(extract, "prepare", return_value=self.files):
            return extract.extract(self.root.parent / "source", self.root, apply=True)

    def test_isolated_refresh_does_not_replace_local_work(self):
        readme = self.root / "README.md"
        readme.write_text("owner edits")
        self.assertEqual(self.refresh(), len(self.files))
        self.assertEqual(self.refresh(), 0)
        self.assertEqual(readme.read_text(), "owner edits")
        before = extract.read(self.root, "LICENSE")
        self.files["LICENSE"] = b"New reviewed license"
        target = self.root / "frontend/test-app/main.jsx"
        target.write_text("local draft")
        with self.assertRaisesRegex(ValueError, "independent destination"):
            self.refresh()
        self.assertEqual(target.read_text(), "local draft")
        self.assertEqual(extract.read(self.root, "LICENSE"), before)
        with self.assertRaisesRegex(ValueError, "does not match"):
            extract.verify(self.root)

    def test_interrupted_refresh_can_resume_with_the_same_input(self):
        self.refresh()
        self.files["LICENSE"] = b"updated license"
        self.files["docs/protocol-lab.md"] = b"updated guide"
        (self.root / "LICENSE").write_bytes(self.files["LICENSE"])
        self.assertEqual(self.refresh(), 1)
        self.assertEqual(self.refresh(), 0)
        self.assertEqual(extract.read(self.root, "docs/protocol-lab.md"), b"updated guide")

    def test_default_comparison_reports_unapplied_files_without_writing(self):
        self.refresh()
        name = "frontend/test-app/lab/check-lab.mjs"
        original = extract.read(self.root, name)
        self.files[name] = original + b"\n"
        with patch.object(extract, "prepare", return_value=self.files):
            with self.assertRaisesRegex(ValueError, "check-lab.mjs"):
                extract.extract(self.root.parent / "source", self.root)
        self.assertEqual(extract.read(self.root, name), original)
        extract.verify(self.root)

    def test_refuses_linked_source_or_destination_and_changed_notice(self):
        target = self.root / "LICENSE"
        target.symlink_to(extract.ROOT / "LICENSE")
        with self.assertRaisesRegex(ValueError, "link"):
            self.refresh()
        target.unlink()
        (self.root / "frontend").symlink_to(extract.ROOT / "frontend", target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "directory"):
            self.refresh()
        (self.root / "frontend").unlink()
        next(iter((self.root / "licenses").iterdir())).write_text("truncated")
        with self.assertRaisesRegex(ValueError, "font notice"):
            self.refresh()

    def test_source_change_after_planning_leaves_destination_untouched(self):
        changed = {**self.files, "LICENSE": b"concurrent edit"}
        with patch.object(extract, "prepare", side_effect=[self.files, changed]):
            with self.assertRaisesRegex(ValueError, "Source changed"):
                extract.extract(self.root.parent / "source", self.root, apply=True)
        self.assertFalse((self.root / "LICENSE").exists())

    def test_test_only_set_excludes_private_runtime_and_offline_distribution(self):
        names = set(extract.SOURCES)
        self.assertEqual(len(names), len(extract.SOURCES))
        for name in names:
            self.assertNotRegex(name, r"(?:^|/)(?:\.env|\.git|node_modules|offline|dist|wallet|backend)(?:/|\.|$)")
            self.assertNotRegex(name, r"\.(?:key|pem|crt|zip|tgz|wasm)$")
        self.assertNotIn("frontend/src/lib/inventoryReview.js", names)
        self.assertNotIn("frontend/src/App.jsx", names)
        self.assertNotIn("frontend/package.json", names)
        self.assertNotIn("frontend/package-lock.json", names)
        self.assertTrue(all(name.startswith("frontend/") for name in extract.GENERATED))
        test = self.files["frontend/test-app/lab/Lab.test.jsx"].decode()
        for name in extract.HOSTED_REQUIRED:
            self.assertIn(name, test)
        for name in extract.OFFLINE_ONLY:
            self.assertNotIn(name, test)

    def test_hosted_split_refuses_a_missing_case_even_with_the_same_count(self):
        header = "import { inspectInventory, inventoryTool } from './offline/inventory.js'\n"
        source = header + self.files["frontend/test-app/lab/Lab.test.jsx"].decode()
        source += "".join("it('" + name + "', () => {\n  inventoryTool()\n})\n\n" for name in extract.OFFLINE_ONLY)
        self.assertNotIn("inventoryTool", extract.hosted_tests(source))
        for name in extract.HOSTED_REQUIRED:
            with self.assertRaisesRegex(ValueError, "Required Lab test"):
                extract.hosted_tests(source.replace(name, "new name"))

    def test_lock_derivation_ignores_unrelated_packages_and_refuses_drift(self):
        source = json.loads(self.files["frontend/package-lock.json"])
        source["packages"][""] = {"name": "covex-frontend", "scripts": {"postinstall": "unrelated"}}
        source["packages"]["node_modules/no-test-dependency"] = {"version": "0.1.0"}
        manifest, result = npm_subset.subset(json.dumps(source))
        self.assertEqual(result, self.files["frontend/package-lock.json"])
        self.assertEqual(manifest, self.files["frontend/package.json"])
        for name in ("postinstall", "prebuild", "build:webwallet"):
            self.assertNotIn(name, json.loads(manifest)["scripts"])
        for bad in [{"version": "999.0.0"}, {"integrity": ""}, {"resolved": "file:unrelated"}, {"link": True}]:
            target = source["packages"]["node_modules/react"]
            with patch.dict(target, bad), self.assertRaises(ValueError):
                npm_subset.subset(json.dumps(source))
        del source["packages"]["node_modules/scheduler"]
        with self.assertRaisesRegex(ValueError, "scheduler"):
            npm_subset.subset(json.dumps(source))


if __name__ == "__main__":
    unittest.main()
