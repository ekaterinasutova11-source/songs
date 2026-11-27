#!/bin/bash
# The remote repository must be explicitly provisioned and its id pinned first.
set -euo pipefail
umask 077
# Hold the configuration generation stable while selecting repository/key/ID.
exec 8>/run/lock/songs-cloud-config.lock
flock -s -w 900 8
export RCLONE_CONFIG=/etc/songs/cloud-rclone.conf
test -s /etc/songs/cloud-repository
export RESTIC_REPOSITORY
IFS= read -r RESTIC_REPOSITORY < /etc/songs/cloud-repository
[[ "$RESTIC_REPOSITORY" =~ ^rclone:songscloud:Songs-private-backups/[A-Za-z0-9_-]+$ ]] || { echo 'Invalid pinned cloud repository location' >&2; exit 1; }
export RESTIC_PASSWORD_FILE=/etc/songs/cloud-backup-password
export RESTIC_CACHE_DIR=/var/cache/songs-restic-cloud
export RCLONE_YANDEX_UPLOAD_WAIT=3s
export RCLONE_TRANSFERS=1
export RCLONE_CHECKERS=2
# Pin the maintained Yandex implementation, not the old distribution binary.
test -x /usr/local/bin/rclone
restic() { command restic -o rclone.program=/usr/local/bin/rclone -o rclone.connections=2 "$@"; }
install -d -m 700 "$RESTIC_CACHE_DIR"
test -s /etc/songs/cloud-repository-id
systemctl start songs-backup.service
# Prevent source snapshot retention/pruning while copying to the independent repo.
exec 9>/run/lock/songs-backup.lock
flock -w 600 9
actual=$(restic cat config | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
test "$actual" = "$(cat /etc/songs/cloud-repository-id)"
# Keep a fixed storage budget; never subscribe or upgrade an account automatically.
bytes=$(rclone size songscloud:Songs-private-backups --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["bytes"])')
if (( bytes > 8589934592 )); then echo 'Cloud backup exceeded its 8 GiB budget; review retention' >&2; exit 1; fi
restic copy --from-repo /var/backups/songs-restic --from-password-file /etc/songs/backup-password --tag songs
# A listed object is not sufficient evidence of a completed Yandex upload.
python3 /opt/songs/migration/verify-cloud-metadata.py
# A provider may list an object but return HTTP 500 forever when reading it.
# Interrupt only this read-only check on timeout; never mark such a run successful.
timeout --signal=INT --kill-after=30s 1200s /usr/bin/restic -o rclone.program=/usr/local/bin/rclone -o rclone.connections=2 check --read-data
bytes=$(rclone size songscloud:Songs-private-backups --json | python3 -c 'import json,sys;print(json.load(sys.stdin)["bytes"])')
if (( bytes > 8589934592 )); then echo 'Cloud backups exceeded their combined 8 GiB budget' >&2; exit 1; fi
# Retain snapshots; no cloud data packs are automatically purged here.
restic forget --tag songs --group-by host --keep-daily 14 --keep-weekly 8 --keep-monthly 6 --keep-tag cloud-recovery-preserved
date --utc +%FT%TZ > /var/backups/songs-cloud-last-success
echo 'Independent encrypted cloud backup completed'
