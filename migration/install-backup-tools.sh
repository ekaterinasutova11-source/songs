#!/bin/bash
# Pinned official rclone. Does not open or change any backup repository/config.
set -euo pipefail
umask 077
[[ $(id -u) == 0 && $(uname -m) == x86_64 ]] || { echo 'Requires root on x86_64' >&2; exit 1; }
version=1.75.2
archive=rclone-v$version-linux-amd64.zip
prefix=/opt/songs-tools/rclone-v$version-linux-amd64
expected=349ac8fba6ff65d6247043f1750cdcb518ec5d500ef91463a10d37c0ccdf3702
if [[ -e /usr/local/bin/rclone || -L /usr/local/bin/rclone ]]; then
  [[ -L /usr/local/bin/rclone && $(readlink /usr/local/bin/rclone) == "$prefix/rclone" ]] || { echo 'Refusing to replace unknown /usr/local/bin/rclone' >&2; exit 1; }
fi
[[ ! -L /opt/songs-tools && ! -L "$prefix" ]] || exit 1
work=$(mktemp -d /var/tmp/songs-rclone-install.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
mkdir -m 700 "$work/gnupg"
get() { curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "$1" -o "$2"; }
get "https://downloads.rclone.org/v$version/$archive" "$work/$archive"
get "https://downloads.rclone.org/v$version/SHA256SUMS" "$work/SHA256SUMS"
get https://rclone.org/KEYS "$work/KEYS"
gpg --homedir "$work/gnupg" --batch --import "$work/KEYS"
# SHA256SUMS itself is clear-signed, not a detached .asc file.
gpg --homedir "$work/gnupg" --batch --status-fd 1 --verify "$work/SHA256SUMS" > "$work/PGP-STATUS.txt"
awk '$1=="[GNUPG:]" && $2=="VALIDSIG" && ($3=="E3B358DC858FB307F48170B9CB0DBEBC5F32C81D" || $3=="FBF737ECE9F8AB18604BD2AC93935E02FF3B54FA") {ok=1} END {exit !ok}' "$work/PGP-STATUS.txt"
test "$(awk -v name="$archive" '$2==name {print $1}' "$work/SHA256SUMS")" = "$expected"
printf '%s  %s\n' "$expected" "$work/$archive" | sha256sum --check --status
python3 - "$work/$archive" "$work/rclone" <<'PY'
import pathlib,stat,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    info=archive.getinfo('rclone-v1.75.2-linux-amd64/rclone')
    assert not stat.S_ISLNK(info.external_attr >> 16)
    with archive.open(info) as source, open(sys.argv[2],'xb') as target:
        import shutil
        shutil.copyfileobj(source,target)
PY
chmod 755 "$work/rclone"
test "$("$work/rclone" version | head -n 1)" = 'rclone v1.75.2'
install -d -m 755 /opt/songs-tools "$prefix"
install -m 755 "$work/rclone" "$prefix/rclone.new"
mv -Tf -- "$prefix/rclone.new" "$prefix/rclone"
install -m 644 "$work/SHA256SUMS" "$prefix/RELEASE-SHA256SUMS"
install -m 644 "$work/PGP-STATUS.txt" "$prefix/RELEASE-PGP-STATUS.txt"
sha256sum "$prefix/rclone" > "$prefix/BINARY-SHA256SUMS"
chmod 644 "$prefix/BINARY-SHA256SUMS"
ln -s "$prefix/rclone" "$work/rclone.link"
mv -Tf -- "$work/rclone.link" /usr/local/bin/rclone
"$prefix/rclone" version
cat "$prefix/BINARY-SHA256SUMS"
