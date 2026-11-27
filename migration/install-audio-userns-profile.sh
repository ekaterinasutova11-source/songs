#!/bin/bash
# Run after the signed FFmpeg build and synthetic staging are ready.
set -euo pipefail
umask 077
[[ $(id -u) == 0 ]] || exit 1
profile=/etc/apparmor.d/songs-bwrap
setting=/etc/sysctl.d/90-songs-userns.conf
previous=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)
[[ ! -e "$profile" && ! -e "$setting" ]] || { echo 'Refusing to overwrite existing policy files' >&2; exit 1; }
loaded=false
rollback() {
  result=$?
  trap - ERR
  sysctl -w "kernel.apparmor_restrict_unprivileged_userns=$previous"
  if [[ "$loaded" == true ]]; then apparmor_parser -R "$profile" || true; fi
  rm -f -- "$profile" "$setting"
  echo 'Profile test failed; exact previous sysctl restored and only new policy files removed' >&2
  exit "$result"
}
trap rollback ERR
if ! command -v apparmor_parser >/dev/null; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends apparmor
fi
cat > "$profile" <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
profile songs-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
PROFILE
chmod 644 "$profile"
apparmor_parser -r "$profile"
loaded=true
sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
runuser -u songs -- setpriv --no-new-privs env SYNTHETIC_SECRET_MARKER=synthetic /usr/local/bin/node /var/tmp/songs-audio-proof-20261024/tests/audio-security-smoke.mjs
if runuser -u songs -- setpriv --no-new-privs unshare -Urn true 2>/dev/null; then
  echo 'Unprofiled userns unexpectedly succeeded under restriction' >&2
  false
fi
cat > "$setting" <<'SYSCTL'
# Ubuntu userns restriction remains enabled; only bwrap has an allow profile.
kernel.apparmor_restrict_unprivileged_userns=1
SYSCTL
chmod 644 "$setting"
trap - ERR
echo 'AppArmor profile and persistent userns restriction installed; synthetic proof succeeded'
