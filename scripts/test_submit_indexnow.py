#!/usr/bin/env python3
"""Unit tests for scripts/submit_indexnow.py."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

import submit_indexnow


class SubmitIndexNowTests(unittest.TestCase):
    def test_parse_changed_paths_handles_add_modify_delete_rename(self) -> None:
        raw = "\n".join(
            [
                "A\tdata/investigations/B0G4ZVJ7N3.json",
                "M\tdata/investigations/B07X41PWTY.json",
                "D\tdata/investigations/B0GTQFX61X.json",
                "R100\tdata/investigations/B0OLD00001.json\tdata/investigations/B0NEW00002.json",
                "M\tdata/recommendations/today.json",
                "",
            ]
        )
        paths = submit_indexnow.parse_changed_paths(raw)
        self.assertEqual(
            paths,
            [
                "data/investigations/B0G4ZVJ7N3.json",
                "data/investigations/B07X41PWTY.json",
                "data/investigations/B0GTQFX61X.json",
                "data/investigations/B0OLD00001.json",
                "data/investigations/B0NEW00002.json",
                "data/recommendations/today.json",
            ],
        )

    def test_paths_to_urls_deduplicates_and_lowercases_asins(self) -> None:
        paths = [
            "data/investigations/B0G4ZVJ7N3.json",
            "data/investigations/b0g4zvj7n3.json",
            "data/investigations/4001141272.json",
            "data/investigations/not-an-asin.json",
            "data/recommendations/today.json",
            "static/css/style.css",
        ]
        urls = submit_indexnow.paths_to_urls(paths)
        self.assertEqual(
            urls,
            [
                "https://www.amazon-hikaku.com/",
                "https://www.amazon-hikaku.com/4001141272/",
                "https://www.amazon-hikaku.com/b0g4zvj7n3/",
                "https://www.amazon-hikaku.com/recommendations/",
            ],
        )

    def test_load_key_validates_filename_and_content(self) -> None:
        key = "630aceef63889f76a0b78adea8c8c1a1"
        with tempfile.TemporaryDirectory() as tmpdir:
            key_path = Path(tmpdir) / f"{key}.txt"
            key_path.write_text(key, encoding="utf-8")
            self.assertEqual(submit_indexnow.load_key(key_path), key)

            mismatch_path = Path(tmpdir) / "wrongname.txt"
            mismatch_path.write_text(key, encoding="utf-8")
            with self.assertRaises(ValueError):
                submit_indexnow.load_key(mismatch_path)

    def test_main_handles_429_gracefully(self) -> None:
        key = "630aceef63889f76a0b78adea8c8c1a1"
        with tempfile.TemporaryDirectory() as tmpdir:
            key_path = Path(tmpdir) / f"{key}.txt"
            key_path.write_text(key, encoding="utf-8")
            with (
                mock.patch.object(
                    submit_indexnow,
                    "collect_changed_paths",
                    return_value=["data/investigations/B0G4ZVJ7N3.json"],
                ),
                mock.patch.object(
                    submit_indexnow,
                    "submit_batch",
                    return_value=(429, "Too Many Requests", "600"),
                ),
            ):
                rc = submit_indexnow.main(["--hours", "13", "--key-file", str(key_path)])
                self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
