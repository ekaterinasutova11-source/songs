#!/bin/bash
set -euo pipefail
umask 077
exec 9>/run/lock/songs-backup.lock
# Desktop SFTP copies hold a shared lock; wait instead of racing their reader
# or reporting a skipped backup as a fresh success.
flock -w 900 9
export RESTIC_REPOSITORY=/var/backups/songs-restic
export RESTIC_PASSWORD_FILE=/etc/songs/backup-password
export RESTIC_CACHE_DIR=/var/cache/songs-restic
install -d -m 700 "$RESTIC_CACHE_DIR"
install -d -m 700 /var/backups/songs-snapshot
sqlite3 /var/lib/songs/songs.sqlite '.backup /var/backups/songs-snapshot/songs.sqlite'
test "$(sqlite3 /var/backups/songs-snapshot/songs.sqlite 'PRAGMA integrity_check;')" = ok
dpkg-query -W -f='${binary:Package}\t${Version}\n' > /var/backups/songs-snapshot/packages.tsv
apt-mark showmanual > /var/backups/songs-snapshot/manual-packages.txt
# Existing repositories must never silently become a new empty backup.
test -s /etc/songs/local-repository-id
actual=$(restic cat config | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
test "$actual" = "$(cat /etc/songs/local-repository-id)"
# Blobs are immutable and never garbage-collected while a snapshot is captured.
shopt -s nullglob
restic backup --tag songs /var/backups/songs-snapshot/songs.sqlite /var/backups/songs-snapshot/packages.tsv /var/backups/songs-snapshot/manual-packages.txt /var/lib/songs/blobs /etc/songs /etc/nginx /etc/letsencrypt /etc/ssh /root/.ssh/authorized_keys /etc/ufw /etc/apparmor.d/songs-bwrap /etc/sysctl.d/90-songs-userns.conf /opt/songs /opt/songs-tools /opt/certbot /usr/local/bin/node /usr/local/bin/rclone /var/www/songs /etc/systemd/system/songs*.service /etc/systemd/system/songs*.service.d /etc/systemd/system/songs*.timer /usr/local/sbin/songs-*
# Group by host, not the evolving set of include paths: adding a certificate or
# tool must not keep a second independent retention history forever.
restic forget --tag songs --group-by host --keep-daily 7 --keep-weekly 4 --keep-monthly 2 --prune
restic check
date --utc +%FT%TZ > /var/backups/songs-last-success
