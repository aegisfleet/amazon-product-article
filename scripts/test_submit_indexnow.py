#!/usr/bin/env python3
"""Unit and git-history regression tests for scripts/submit_indexnow.py."""

from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import submit_indexnow

DUMMY_TEST_KEY = "00000000111111112222222233333333"


def _git(repo: Path, *args: str, commit_time: datetime | None = None) -> None:
    env = os.environ.copy()
    env.setdefault("GIT_AUTHOR_NAME", "Test User")
    env.setdefault("GIT_AUTHOR_EMAIL", "test@example.com")
    env.setdefault("GIT_COMMITTER_NAME", "Test User")
    env.setdefault("GIT_COMMITTER_EMAIL", "test@example.com")
    if commit_time is not None:
        iso = commit_time.strftime("%Y-%m-%dT%H:%M:%S+00:00")
        env["GIT_AUTHOR_DATE"] = iso
        env["GIT_COMMITTER_DATE"] = iso
    subprocess.run(["git", *args], cwd=str(repo), env=env, check=True, capture_output=True, text=True)


def _write_investigation(repo: Path, asin: str) -> None:
    target = repo / "data" / "investigations" / f"{asin}.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('{"asin": "' + asin + '"}', encoding="utf-8")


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
        with tempfile.TemporaryDirectory() as tmpdir:
            key_path = Path(tmpdir) / f"{DUMMY_TEST_KEY}.txt"
            key_path.write_text(DUMMY_TEST_KEY, encoding="utf-8")
            self.assertEqual(submit_indexnow.load_key(key_path), DUMMY_TEST_KEY)

            mismatch_path = Path(tmpdir) / "wrongname.txt"
            mismatch_path.write_text(DUMMY_TEST_KEY, encoding="utf-8")
            with self.assertRaises(ValueError):
                submit_indexnow.load_key(mismatch_path)

    def test_main_handles_429_gracefully(self) -> None:
        with (
            mock.patch.object(submit_indexnow, "load_key", return_value=DUMMY_TEST_KEY),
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
            rc = submit_indexnow.main(["--hours", "13"])
            self.assertEqual(rc, 0)

    def test_collect_changed_paths_includes_delayed_merge_and_direct_commit(self) -> None:
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as tmpdir:
            repo = Path(tmpdir) / "repo"
            repo.mkdir()
            _git(repo, "init", "-b", "main")

            # Base commit 30 hours ago on main
            _write_investigation(repo, "B0BASE0001")
            _git(repo, "add", ".")
            _git(repo, "commit", "-m", "base article", commit_time=now - timedelta(hours=30))

            # Feature branch commit authored 20 hours ago (older than 13h window)
            _git(repo, "checkout", "-b", "feature/delayed-pr")
            _write_investigation(repo, "B0MRGD0002")
            _git(repo, "add", ".")
            _git(repo, "commit", "-m", "delayed branch article", commit_time=now - timedelta(hours=20))

            # Direct commit on main 2 hours ago
            _git(repo, "checkout", "main")
            _write_investigation(repo, "B0DIRC0003")
            _git(repo, "add", ".")
            _git(repo, "commit", "-m", "direct main article", commit_time=now - timedelta(hours=2))

            # Merge the old feature branch into main 1 hour ago
            _git(
                repo,
                "merge",
                "--no-ff",
                "feature/delayed-pr",
                "-m",
                "merge delayed PR",
                commit_time=now - timedelta(hours=1),
            )

            changed = submit_indexnow.collect_changed_paths(13, repo_dir=repo)
            urls = submit_indexnow.paths_to_urls(changed)
            self.assertEqual(
                urls,
                [
                    "https://www.amazon-hikaku.com/b0dirc0003/",
                    "https://www.amazon-hikaku.com/b0mrgd0002/",
                ],
            )

    def test_collect_changed_paths_raises_on_insufficient_shallow_clone(self) -> None:
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as tmpdir:
            origin = Path(tmpdir) / "origin"
            shallow = Path(tmpdir) / "shallow"
            origin.mkdir()
            _git(origin, "init", "-b", "main")

            _write_investigation(origin, "B0BASE0001")
            _git(origin, "add", ".")
            _git(origin, "commit", "-m", "base", commit_time=now - timedelta(hours=30))

            _write_investigation(origin, "B0RECN0002")
            _git(origin, "add", ".")
            _git(origin, "commit", "-m", "recent", commit_time=now - timedelta(hours=2))

            subprocess.run(
                ["git", "clone", "--depth=1", f"file://{origin}", str(shallow)],
                check=True,
                capture_output=True,
                text=True,
            )

            with self.assertRaises(RuntimeError):
                submit_indexnow.collect_changed_paths(13, repo_dir=shallow)


if __name__ == "__main__":
    unittest.main()
