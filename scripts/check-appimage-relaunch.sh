#!/bin/bash
# Starts a real AppImage through the production restart helper and shows that
# the same file cannot mount under no_new_privs, which is how Electron's
# relaunch helper starts it (#697). Needs /dev/fuse; a container has none.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
proof_dir="$root/appimage-restart-proof"
rm -rf "$proof_dir"
mkdir -p "$proof_dir"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [ ! -e /dev/fuse ]; then
  echo "this check needs /dev/fuse" >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64)
    runtime_name=runtime-x86_64
    runtime_sum=617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
    ;;
  aarch64 | arm64)
    runtime_name=runtime-aarch64
    runtime_sum=9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900
    ;;
  *)
    echo "unsupported architecture $(uname -m)" >&2
    exit 1
    ;;
esac

curl -fsSL -o "$work/$runtime_name" \
  "https://github.com/AppImage/type2-runtime/releases/download/continuous/$runtime_name"
echo "$runtime_sum  $work/$runtime_name" | sha256sum -c -

mkdir -p "$work/AppDir"
cat > "$work/AppDir/AppRun" << 'EOF'
#!/bin/sh
out="${INFINITARY_APPIMAGE_PROOF:?}"
mounted=0
if awk -v d="$APPDIR" '$2 == d { found = 1 } END { exit found ? 0 : 1 }' /proc/mounts; then
  mounted=1
fi
noprivs=$(awk '/NoNewPrivs/ { print $2 }' /proc/self/status)
{
  echo "noprivs=$noprivs"
  echo "mounted=$mounted"
  echo "APPDIR=${APPDIR-}"
  echo "APPIMAGE=${APPIMAGE-}"
  echo "ARGV0=${ARGV0-}"
  echo "OWD=${OWD-}"
  echo "PATH=${PATH-}"
  echo "LD_LIBRARY_PATH=${LD_LIBRARY_PATH-}"
} > "$out"
EOF
chmod +x "$work/AppDir/AppRun"

mksquashfs "$work/AppDir" "$work/image.squashfs" -all-root -noappend -quiet
cat "$work/$runtime_name" "$work/image.squashfs" > "$work/proof.AppImage"
chmod +x "$work/proof.AppImage"

set +e
INFINITARY_APPIMAGE_PROOF="$proof_dir/noprivs" \
  setpriv --no-new-privs "$work/proof.AppImage" \
  > "$proof_dir/noprivs.out" 2> "$proof_dir/noprivs.err"
noprivs_status=$?
set -e
if [ -f "$proof_dir/noprivs" ]; then
  echo "the file ran under no_new_privs" >&2
  exit 1
fi
if [ "$noprivs_status" -eq 0 ]; then
  echo "a start under no_new_privs exited 0" >&2
  exit 1
fi
if ! grep -E -q 'Cannot mount|Operation not permitted' "$proof_dir/noprivs.err"; then
  echo "a start under no_new_privs did not fail to mount" >&2
  cat "$proof_dir/noprivs.err" >&2
  exit 1
fi

INFINITARY_APPIMAGE_PROOF="$proof_dir/direct" "$work/proof.AppImage"
grep -q '^noprivs=0$' "$proof_dir/direct"
grep -q '^mounted=1$' "$proof_dir/direct"

node --experimental-strip-types "$root/scripts/check-appimage-relaunch.ts" \
  "$work/proof.AppImage" "$proof_dir/helper"
for _ in $(seq 1 150); do
  [ -f "$proof_dir/helper" ] && break
  sleep 0.1
done
if [ ! -f "$proof_dir/helper" ]; then
  echo "the restart helper did not start the file" >&2
  exit 1
fi
grep -q '^noprivs=0$' "$proof_dir/helper"
grep -q '^mounted=1$' "$proof_dir/helper"
if grep -F -q /tmp/old-appimage-mount "$proof_dir/helper"; then
  echo "the old mount was still in the new file's environment" >&2
  cat "$proof_dir/helper" >&2
  exit 1
fi
echo "appimage restart check passed"
