import json
import tempfile
import unittest
from pathlib import Path

from scripts.match_photos import main


class MatchPhotosTest(unittest.TestCase):
    def test_dry_run_reports_missing_and_conflicts_and_copy_uses_original_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = root / "original"
            destination = root / "target"
            original.mkdir()
            (original / "second").mkdir()
            (original / "样片.01.JPG").write_bytes(b"jpeg-original")
            (original / "样片.01.CR3").write_bytes(b"raw-original")
            (original / "重复.jpg").write_bytes(b"first")
            (original / "second" / "重复.JPG").write_bytes(b"second")
            source = root / "selected.txt"
            source.write_text('"样片.01.webp",重复.jpg,找不到.jpg', encoding="utf-8")
            args = [str(source), str(original), str(destination), "--recursive", "--ignore-extension", "--comma"]
            dry_report = root / "dry.json"
            self.assertEqual(main([*args, "--report", str(dry_report)]), 2)
            result = json.loads(dry_report.read_text(encoding="utf-8"))
            self.assertTrue(result["dry_run"])
            self.assertEqual(result["missing"], ["找不到.jpg"])
            self.assertEqual(result["conflicts"][0]["name"], "重复.jpg")
            self.assertFalse(destination.exists())
            destination.mkdir()
            (destination / "样片.01.JPG").write_bytes(b"keep")
            report = root / "copy.json"
            self.assertEqual(main([*args, "--copy", "--report", str(report)]), 2)
            self.assertEqual((original / "样片.01.JPG").read_bytes(), b"jpeg-original")
            self.assertEqual((destination / "样片.01.JPG").read_bytes(), b"keep")
            self.assertEqual((destination / "样片.01.CR3").read_bytes(), b"raw-original")
            self.assertFalse((destination / "重复.jpg").exists())


if __name__ == "__main__":
    unittest.main()
