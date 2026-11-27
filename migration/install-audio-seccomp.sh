#!/bin/bash
# A small static BPF program blocks further namespaces without writing proc sysctls.
set -euo pipefail
umask 077
[[ $(id -u) == 0 ]] || exit 1
target=/opt/songs-tools/ffmpeg-8.1.3/share/songs-audio.seccomp
work=$(mktemp -d /var/tmp/songs-seccomp-build.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
cat > "$work/filter.c" <<'C'
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <linux/sched.h>
#include <sys/syscall.h>
#include <stddef.h>
#include <errno.h>
#include <stdio.h>
#if !defined(__x86_64__)
#error This filter must be reviewed for the target architecture
#endif
int main(void) {
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, AUDIT_ARCH_X86_64, 1, 0),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data, nr)),
    BPF_JUMP(BPF_JMP|BPF_JSET|BPF_K, 0x40000000U, 0, 1),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, __NR_unshare, 0, 1),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, __NR_setns, 0, 1),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, __NR_clone3, 0, 1),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|ENOSYS),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, __NR_clone, 0, 3),
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP|BPF_JSET|BPF_K, CLONE_NEWUSER, 0, 1),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO|EPERM),
    BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ALLOW)
  };
  return fwrite(filter, sizeof(filter), 1, stdout) == 1 ? 0 : 1;
}
C
cc -std=c11 -O2 -Wall -Wextra -Werror "$work/filter.c" -o "$work/export-filter"
install -d -m 755 "$(dirname "$target")"
"$work/export-filter" > "$target.new"
chmod 644 "$target.new"
mv -f -- "$target.new" "$target"
sha256sum "$target"
