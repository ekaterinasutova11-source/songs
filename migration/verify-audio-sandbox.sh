#!/bin/bash
# Run as root before/after reboot. Synthetic inputs only; no credentials needed.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'Run as root' >&2; exit 1; }
test "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns)" = 1
grep -q '^songs-bwrap ' /sys/kernel/security/apparmor/profiles
test -r /opt/songs-tools/ffmpeg-8.1.3/share/songs-audio.seccomp
test -r /opt/songs/tests/audio-security-smoke.mjs
systemd-run --unit=songs-audio-sandbox-verification --wait --pipe --collect \
  -p User=songs -p Group=songs -p NoNewPrivileges=yes \
  -p PrivateTmp=yes -p ProtectHome=yes -p ProtectSystem=strict \
  -p ProtectKernelTunables=yes -p ProtectKernelModules=yes \
  -p ProtectControlGroups=yes -p RestrictSUIDSGID=yes \
  -p UMask=0077 -p MemoryMax=768M -p LimitNOFILE=8192 \
  -p WorkingDirectory=/opt/songs -p ReadWritePaths=/var/lib/songs \
  /usr/local/bin/node /opt/songs/tests/audio-security-smoke.mjs
# Expected JSON: ok=true; isolation.noDatabase/noKeys/noProc/noNetwork/
# noFurtherNamespaces=true; waveformBins=480; renderedBytes=8685;
# duration=2.499875; pitchHz=880; originalPreserved=true. Unit exit status 0.
