#!/bin/bash
# Read-only acceptance test: restores into a new private directory, never the live database.
set -euo pipefail
umask 077
exec 8>/run/lock/songs-cloud-config.lock
flock -s -w 900 8
config=${SONGS_CLOUD_CONFIG_DIR:-/etc/songs}
export RCLONE_CONFIG="$config/cloud-rclone.conf"
test -s "$config/cloud-repository"
export RESTIC_REPOSITORY
IFS= read -r RESTIC_REPOSITORY < "$config/cloud-repository"
[[ "$RESTIC_REPOSITORY" =~ ^rclone:songscloud:Songs-private-backups/[A-Za-z0-9_-]+$ ]] || { echo 'Invalid pinned cloud repository location' >&2; exit 1; }
export RESTIC_PASSWORD_FILE="$config/cloud-backup-password"
export RESTIC_CACHE_DIR=/var/cache/songs-restic-cloud
restic() { command restic -o rclone.program=/usr/local/bin/rclone "$@"; }
target=${1:-/var/tmp/songs-cloud-restore-$(date --utc +%Y%m%dT%H%M%SZ)}
[[ "$target" =~ ^/var/tmp/songs-cloud-restore-[A-Za-z0-9._-]+$ ]] || { echo 'Unexpected restore target' >&2; exit 1; }
test ! -e "$target" && test ! -L "$target"
mkdir -m 700 -- "$target"
actual=$(restic cat config | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])')
test "$actual" = "$(cat "$config/cloud-repository-id")"
# Resolve and record the snapshot before restore; a concurrent backup must not
# silently change which point in time is under acceptance.
snapshot=${2:-$(restic snapshots --json --tag songs | python3 -c 'import json,sys; rows=json.load(sys.stdin); print(max(rows,key=lambda x:x["time"])["id"])')}
[[ "$snapshot" =~ ^[0-9a-f]{64}$ ]] || { echo 'Expected a full pinned snapshot ID' >&2; exit 1; }
printf '%s\n' "$snapshot" > "$target/verified-snapshot-id"
restic restore "$snapshot" --target "$target" --verify
node /opt/songs/migration/verify-data.mjs "$target/var/backups/songs-snapshot/songs.sqlite" "$target/var/lib/songs/blobs" > "$target/material-verification.json"
test -s "$target/opt/songs/source.bundle"
test -s "$target/opt/songs/source-current.tar.gz"
(cd "$target/opt/songs" && sha256sum -c source-current.sha256)
tar -tzf "$target/opt/songs/source-current.tar.gz" > /dev/null
test -x "$target/opt/songs-tools/node-v24.22.1-linux-x64/bin/node"
test -x "$target/opt/songs-tools/ffmpeg-8.1.3/bin/ffmpeg"
test -s "$target/opt/songs-tools/ffmpeg-8.1.3/share/songs-audio.seccomp"
test -s "$target/etc/apparmor.d/songs-bwrap"
test -s "$target/etc/sysctl.d/90-songs-userns.conf"
test -s "$target/etc/songs/android-signing/update-signing.p12"
test -s "$target/etc/songs/android-signing/signing.properties"
test -x "$target/opt/certbot/bin/certbot"
test -L "$target/usr/local/bin/node"
test -L "$target/usr/local/bin/rclone"
test -x "$target/opt/songs-tools/rclone-v1.75.2-linux-amd64/rclone"
python3 - "$target" <<'PY'
import hashlib,pathlib,sys
root=pathlib.Path(sys.argv[1])
for prefix,manifest in [('/opt/songs-tools/ffmpeg-8.1.3','SHA256SUMS'),('/opt/songs-tools/rclone-v1.75.2-linux-amd64','BINARY-SHA256SUMS')]:
    for line in (root / prefix.lstrip('/') / manifest).read_text().splitlines():
        expected,name=line.split(None,1)
        original=pathlib.PurePosixPath(name.strip())
        if '..' in original.parts or not str(original).startswith(prefix+'/'):raise SystemExit('Unexpected tool checksum path')
        digest=hashlib.sha256()
        with (root / str(original).lstrip('/')).open('rb') as stream:
            for chunk in iter(lambda:stream.read(1048576),b''):digest.update(chunk)
        if digest.hexdigest()!=expected:raise SystemExit('Restored tool checksum mismatch')
print('Restored audio/cloud tool SHA-256 verified')
PY
test -s "$target/var/backups/songs-snapshot/packages.tsv"
test -s "$target/var/backups/songs-snapshot/manual-packages.txt"
test -s "$target/var/www/songs/assets/fonts/fonts.css"
test -s "$target/etc/nginx/sites-available/songs"
test -s "$target/etc/systemd/system/songs.service"
test -s "$target/usr/local/sbin/songs-backup"
test -s "$target/etc/songs/app.env"
echo 'Cloud recovery verified: database, material hashes, current source archive, audio tools and isolation, signing key, frontend and operational configuration'
cat "$target/material-verification.json"
