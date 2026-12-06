#!/usr/bin/env python3
"""Submit recently added, updated, or deleted article URLs to IndexNow in a batch.

Collects net file changes from git history over the specified lookback window,
maps them to canonical production URLs on www.amazon-hikaku.com, and submits
them in chunks of up to 10,000 URLs to https://api.indexnow.org/indexnow.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_HOST = "www.amazon-hikaku.com"
DEFAULT_ENDPOINT = "https://api.indexnow.org/indexnow"
MAX_URLS_PER_BATCH = 10_000
INVESTIGATION_RE = re.compile(r"^data/investigations/([A-Za-z0-9]{10})\.json$")
RECOMMENDATIONS_PATH = "data/recommendations/today.json"


def parse_changed_paths(git_output: str) -> list[str]:
    """Extract changed file paths from `git diff/log --name-status` output."""
    paths: list[str] = []
    for raw_line in git_output.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        status = parts[0]
        if status.startswith(("R", "C")) and len(parts) >= 3:
            paths.append(parts[1])
            paths.append(parts[2])
        else:
            paths.append(parts[1])
    return paths


def paths_to_urls(paths: list[str], host: str = DEFAULT_HOST) -> list[str]:
    """Map changed repository file paths to canonical site URLs (deduplicated & sorted)."""
    base = f"https://{host}"
    urls: set[str] = set()
    for path in paths:
        normalized = path.replace("\\", "/")
        match = INVESTIGATION_RE.match(normalized)
        if match:
            asin = match.group(1).lower()
            urls.add(f"{base}/{asin}/")
            continue
        if normalized == RECOMMENDATIONS_PATH:
            urls.add(f"{base}/recommendations/")
            urls.add(f"{base}/")
    return sorted(urls)


def collect_changed_paths(hours: int, repo_dir: Path | None = None) -> list[str]:
    """Collect net file changes within the last `hours` hours safely (ignoring shallow grafts)."""
    cwd = str(repo_dir) if repo_dir else None
    base_res = subprocess.run(
        ["git", "rev-list", "-n", "1", f"--before={hours} hours ago", "HEAD"],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    base_sha = base_res.stdout.strip()
    target_paths = ["data/investigations", RECOMMENDATIONS_PATH]

    if base_sha:
        diff_res = subprocess.run(
            ["git", "diff", "--name-status", f"{base_sha}..HEAD", "--", *target_paths],
            cwd=cwd,
            check=True,
            capture_output=True,
            text=True,
        )
        return parse_changed_paths(diff_res.stdout)

    # Fallback when history is shallower than `hours`: exclude 0-parent shallow boundary commits.
    log_res = subprocess.run(
        [
            "git",
            "log",
            "--min-parents=1",
            f"--since={hours} hours ago",
            "--name-status",
            "--pretty=format:",
            "--",
            *target_paths,
        ],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return parse_changed_paths(log_res.stdout)


def load_key(key_file: Path) -> str:
    """Read and validate the IndexNow key from its verification text file."""
    key = key_file.read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"[A-Za-z0-9-]{8,128}", key):
        raise ValueError(f"Invalid IndexNow key format in {key_file}")
    if key_file.name != f"{key}.txt":
        raise ValueError(f"Key file name {key_file.name} does not match key content {key}.txt")
    return key


def submit_batch(
    urls: list[str],
    host: str,
    key: str,
    endpoint: str = DEFAULT_ENDPOINT,
    timeout: int = 30,
) -> tuple[int, str, str | None]:
    """POST a single batch of URLs to the IndexNow API.

    Returns (status_code, response_body, retry_after_header).
    """
    payload = {
        "host": host,
        "key": key,
        "keyLocation": f"https://{host}/{key}.txt",
        "urlList": urls,
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "amazon-hikaku-indexnow/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace"), resp.headers.get("Retry-After")
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        return exc.code, body, exc.headers.get("Retry-After")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Submit recently changed article URLs to IndexNow.")
    parser.add_argument("--hours", type=int, default=13, help="Lookback window in hours (default: 13)")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Site host (default: {DEFAULT_HOST})")
    parser.add_argument("--key-file", type=Path, required=True, help="Path to static/<key>.txt")
    parser.add_argument("--endpoint", default=DEFAULT_ENDPOINT, help=f"IndexNow endpoint (default: {DEFAULT_ENDPOINT})")
    parser.add_argument("--dry-run", action="store_true", help="Print URLs without sending HTTP requests")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.hours <= 0:
        print("Error: --hours must be a positive integer", file=sys.stderr)
        return 2

    key = load_key(args.key_file)
    changed_paths = collect_changed_paths(args.hours)
    urls = paths_to_urls(changed_paths, host=args.host)

    if not urls:
        print(f"No changed URLs found in the last {args.hours} hours; skipping IndexNow submission.")
        return 0

    print(f"Found {len(urls)} changed URL(s) in the last {args.hours} hours.")
    if args.dry_run:
        for url in urls[:50]:
            print(f"  [dry-run] {url}")
        if len(urls) > 50:
            print(f"  ... and {len(urls) - 50} more")
        return 0

    for offset in range(0, len(urls), MAX_URLS_PER_BATCH):
        batch = urls[offset : offset + MAX_URLS_PER_BATCH]
        status, body, retry_after = submit_batch(
            urls=batch,
            host=args.host,
            key=key,
            endpoint=args.endpoint,
        )
        print(f"IndexNow batch ({len(batch)} URLs): HTTP {status}")
        if status in (200, 202):
            continue
        if status == 429:
            msg = f"IndexNow rate limited (HTTP 429). Retry-After={retry_after or 'unspecified'}. Skipping without failing."
            print(f"::warning::{msg}")
            return 0
        print(f"::error::IndexNow submission failed (HTTP {status}): {body[:500]}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
