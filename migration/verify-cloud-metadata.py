#!/usr/bin/env python3
"""Read-only, bounded verification of encrypted restic index/snapshot uploads."""
import hashlib
import json
import os
import pathlib
import re
import subprocess
import time

repository = os.environ.get('RESTIC_REPOSITORY')
if repository is None:
    repository = pathlib.Path('/etc/songs/cloud-repository').read_text().strip()
if not re.fullmatch(r'rclone:songscloud:Songs-private-backups/[A-Za-z0-9_-]+', repository):
    raise SystemExit('Invalid pinned cloud repository location')
REMOTE = repository.removeprefix('rclone:')
PROGRAM = '/usr/local/bin/rclone'
ENV = dict(os.environ, RCLONE_CONFIG='/etc/songs/cloud-rclone.conf')
OPTIONS = ['--retries', '1', '--low-level-retries', '1', '--timeout', '20s']

def run(arguments, timeout=45):
    return subprocess.run([PROGRAM, *OPTIONS, *arguments], env=ENV,
                          capture_output=True, timeout=timeout)

counts = {}
for area in ('index', 'snapshots'):
    listing = run(['lsjson', f'{REMOTE}/{area}', '--files-only'])
    if listing.returncode:
        raise SystemExit(f'Cannot list cloud {area}; previous success marker retained')
    entries = json.loads(listing.stdout)
    if not entries or len(entries) > 10000:
        raise SystemExit(f'Unexpected cloud {area} inventory')
    counts[area] = 0
    for entry in entries:
        name = entry.get('Path', '')
        size = entry.get('Size', -1)
        if not re.fullmatch('[0-9a-f]{64}', name) or not 0 < size <= 16777216:
            raise SystemExit(f'Unexpected cloud {area} object')
        valid = False
        for delay in (0, 2, 5, 10):
            if delay:
                time.sleep(delay)
            try:
                result = run(['cat', f'{REMOTE}/{area}/{name}'])
                valid = (result.returncode == 0 and len(result.stdout) == size
                         and hashlib.sha256(result.stdout).hexdigest() == name)
            except subprocess.TimeoutExpired:
                valid = False
            if valid:
                break
        if not valid:
            # No automatic repair/removal: keep all data and report the failed run.
            raise SystemExit(f'Cloud {area} read-after-write verification failed; inspect privately')
        counts[area] += 1
print(json.dumps(dict(cloudMetadataSha256Verified=True, **counts)))
