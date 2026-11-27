#!/bin/bash
# Run explicitly as root. Does not change app.env, system ffmpeg, or userns sysctls.
set -euo pipefail
umask 077
version=8.1.3
prefix=/opt/songs-tools/ffmpeg-$version
fingerprint=FCF986EA15E6E293A5644F10B4322F04D67658D8
[[ $(id -u) == 0 ]] || { echo 'Run as root' >&2; exit 1; }
install -d -m 755 /opt/songs-tools
if [[ ${1:-} == --verify ]]; then
  "$prefix/bin/ffmpeg" -version
  "$prefix/bin/ffmpeg" -filters 2>/dev/null | grep rubberband
  "$prefix/bin/ffmpeg" -encoders 2>/dev/null | grep libmp3lame
  "$prefix/bin/ffmpeg" -protocols 2>/dev/null
  sha256sum --check "$prefix/SHA256SUMS"
  exit 0
fi
export DEBIAN_FRONTEND=noninteractive
if [[ ${1:-} == --resume ]]; then
  build=$(realpath -e "${2:?Expected build directory}")
  [[ "$build" =~ ^/var/tmp/songs-ffmpeg-build\.[A-Za-z0-9]+$ && $(stat -c %u "$build") == 0 ]] || { echo 'Invalid build directory' >&2; exit 1; }
else
apt-get update -qq
apt-get install -y --no-install-recommends build-essential pkg-config nasm librubberband-dev libmp3lame-dev bubblewrap curl gnupg xz-utils ca-certificates
build=$(mktemp -d /var/tmp/songs-ffmpeg-build.XXXXXXXX)
chmod 755 "$build"
mkdir -m 700 "$build/gnupg"
download() { curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 "$1" -o "$2"; }
download "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" "$build/source.tar.xz"
download "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz.asc" "$build/source.tar.xz.asc"
download https://ffmpeg.org/ffmpeg-devel.asc "$build/release-key.asc"
fi
gpg --homedir "$build/gnupg" --batch --import "$build/release-key.asc"
gpg --homedir "$build/gnupg" --with-colons --fingerprint "$fingerprint" | awk -F: -v expected="$fingerprint" '$1=="fpr" && $10==expected {found=1} END {exit !found}'
gpg --homedir "$build/gnupg" --batch --status-fd 1 --verify "$build/source.tar.xz.asc" "$build/source.tar.xz" > "$build/verification.txt"
awk -v expected="$fingerprint" '$1=="[GNUPG:]" && $2=="VALIDSIG" && $3==expected {found=1} END {exit !found}' "$build/verification.txt"
tar -xJf "$build/source.tar.xz" -C "$build" --no-same-owner
cd "$build/ffmpeg-$version"
# Native decoders cover the accepted containers; no network, playlists or devices.
./configure --prefix="$prefix" --disable-debug --disable-doc --disable-network --disable-autodetect --disable-avdevice --disable-swscale --disable-ffplay --disable-shared --enable-static --enable-gpl --enable-librubberband --enable-libmp3lame --disable-protocols --enable-protocol=file,pipe --disable-demuxers --enable-demuxer=mp3,wav,mov,aac,ogg,flac,matroska --disable-muxers --enable-muxer=mp3,pcm_s16le --disable-decoders --enable-decoder='aac,aac_fixed,alac,flac,mp3,mp3float,opus,vorbis,pcm_*' --disable-parsers --enable-parser=aac,aac_latm,flac,mpegaudio,opus,vorbis --disable-encoders --enable-encoder=libmp3lame,pcm_s16le --disable-filters --enable-filter=rubberband,aresample,aformat,anull --disable-bsfs > "$build/configure.log" 2>&1
make -j2 > "$build/make.log" 2>&1
make install > "$build/install.log" 2>&1
chmod -R a+rX "$prefix"
"$prefix/bin/ffmpeg" -version | head -n 1
"$prefix/bin/ffmpeg" -filters 2>/dev/null | grep -q rubberband
"$prefix/bin/ffmpeg" -encoders 2>/dev/null | grep -q libmp3lame
"$prefix/bin/ffmpeg" -protocols 2>/dev/null > "$build/protocols.txt"
sha256sum "$prefix/bin/ffmpeg" "$prefix/bin/ffprobe" > "$prefix/SHA256SUMS"
cp "$build/verification.txt" "$prefix/RELEASE-VERIFICATION.txt"
printf 'Build completed: %s\nBuild evidence (remove explicitly after acceptance): %s\n' "$prefix" "$build"
