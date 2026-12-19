import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("discloud_package", Path(__file__).resolve().parents[1] / "scripts" / "package-discloud.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class PackageTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        files = {
            "discloud.config": f"ID={mod.APP_ID}\nTYPE=bot\nMAIN=src/bot.js\n",
            "package.json": '{"version":"0.8.14"}',
            "package-lock.json": "{}",
            "src/bot.js": "console.log('test')",
            "src/utils/scheduler.js": "",
            "src/data/top5Submissions.json": '{"private":"never package"}',
            "src/data/private.js": "never package",
            "src/.env": "secret",
            ".env": "secret",
            "node_modules/private.js": "never package",
            "test/a.js": "never package"
        }
        for name, value in files.items():
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(value)
        self.zip = self.root / "output.zip"
    def test_code_only(self):
        mod.package(self.root, self.zip, "e"*40)
        with ZipFile(self.zip) as archive:
            self.assertEqual(set(archive.namelist()), {
                "discloud.config","package.json","package-lock.json","src/bot.js","src/utils/scheduler.js","src/release-info.json"
            })
            self.assertEqual(json.loads(archive.read("src/release-info.json")), {"version":"0.8.14","commit":"e"*40})
    def test_wrong_target(self):
        (self.root / "discloud.config").write_text("ID=wrong\nTYPE=bot\nMAIN=src/bot.js")
        with self.assertRaises(ValueError):
            mod.package(self.root, self.zip, "e"*40)
        self.assertFalse(self.zip.exists())
    def test_wrong_commit(self):
        with self.assertRaises(ValueError):
            mod.package(self.root, self.zip, "wrong")

if __name__ == "__main__":
    unittest.main()
