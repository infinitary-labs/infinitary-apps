#!/bin/bash
# fetch-back-copies.sh - a release's fetch-back: every copy on every named
# place is fetched back and checked against the upload job's list, with the
# app's own gates run again on what came back, before any cask or feed moves
# (.github/workflows/release.yml, docs/alpha.md "The signed channel
# workflow").
#
# usage: fetch-back-copies.sh mac|other|complete <place>...
#
#   mac        the copies the Mac gates open: the Mac zip and disk image of
#              every place but the old tap
#   other      every other copy, the old tap's Mac zip included, on a machine
#              that need not be a Mac; it lays the Linux release out from the
#              record's copies and leaves its manifest, SHA256SUMS and the list
#              of what it checked in $RUNNER_TEMP/other-copies
#   complete   fetches nothing: fails unless the two lists together name every
#              copy every place holds, each with the upload job's checksum. It
#              reads the other machine's folder from $RUNNER_TEMP/linux-release
#
# The places:
#   record      the record's copies, read with GH_TOKEN, which only reads
#   cloudflare  every Cloudflare download, keyless, beside DOWNLOAD_URL
#   tap         the tap's copies as Homebrew fetches them, keyless, beside
#               TAP_DOWNLOAD_URL
#   old-tap     Firstmate 3000's copies as Homebrew fetches them, keyless,
#               beside OLD_DOWNLOAD_URL
#
# The places are read at once: each check reads only its own place into its
# own folders, so none waits on another (they took 3.3, 3.0, 1.7 and 0.8
# minutes one after another). Each place's log is printed whole once every
# check ended, in the order named, and the run fails naming each place whose
# check failed. Only the record's check holds the token; the keyless ones run
# with none, as the people who download do.
#
# It runs in the source checkout, whose scripts/ holds the Mac gates and the
# Linux renderer, and fetches through the workflow's own fetcher beside it
# (INF-3224). It writes each place's outcome, passed or failed, to
# $GITHUB_OUTPUT under its name.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FETCH="$HERE/fetch-without-credential.sh"
EXPECTED="$RUNNER_TEMP/expected/files.sha256"
RECORD_TOKEN="${GH_TOKEN:-}"
unset GH_TOKEN

PART="${1:-}"
case "$PART" in mac | other | complete) shift ;; *) set -- ;; esac
(($# > 0)) || {
  echo "usage: fetch-back-copies.sh mac|other|complete <record|cloudflare|tap|old-tap>..." >&2
  exit 2
}
for PLACE in "$@"; do
  case "$PLACE" in
    record | cloudflare | tap | old-tap) ;;
    *)
      echo "fetch-back-copies: no place named $PLACE" >&2
      exit 2
      ;;
  esac
done

# The names of the copies one part checks on one place, or every copy the
# place holds. The two parts ask the same question of each held copy and take
# opposite answers, so no copy is left out and none is fetched twice.
copies() {
  local part="$1" place="$2" image=without-image gated NAME
  case "$place" in record | cloudflare) image=with-image ;; esac
  while read -r _ NAME; do
    # No tap carries the disk image, the Windows installer or the Windows app zip.
    [[ "$image" == with-image || ("$NAME" != "$DMG_NAME" && "$NAME" != *.exe && "$NAME" != "$WINDOWS_ZIP_NAME") ]] || continue
    gated=other
    [[ "$place" == old-tap || ("$NAME" != "$ZIP_NAME" && "$NAME" != "$DMG_NAME") ]] || gated=mac
    [[ "$part" == every || "$part" == "$gated" ]] || continue
    echo "$NAME"
  done < "$EXPECTED"
}

if [[ "$PART" == complete ]]; then
  HELD="$(for PLACE in "$@"; do
    copies every "$PLACE" | awk -v place="$PLACE" 'NR == FNR { sha[$2] = $1; next } { print place, sha[$1], $1 }' "$EXPECTED" -
  done | sort)"
  CHECKED="$(cat "$RUNNER_TEMP/mac-copies/checked.txt" "$RUNNER_TEMP/linux-release/checked.txt" | awk '{ print $1, $2, $4 }' | sort)"
  MISSING="$(comm -23 <(echo "$HELD") <(echo "$CHECKED"))"
  if [[ -n "$MISSING" ]]; then
    echo "::error title=A copy was not checked::fetch-back-copies: neither machine checked a copy the places hold; nothing moves until one has. Each is named below." >&2
    echo "$MISSING" >&2
    exit 1
  fi
  echo "fetch-back-copies: both machines together checked every copy on $*: $(wc -l <<< "$HELD" | tr -d ' ') copies"
  exit 0
fi

OUT="$RUNNER_TEMP/$PART-copies"
rm -rf "$OUT" && mkdir -p "$OUT"
LOGS="$(mktemp -d "$RUNNER_TEMP/fetch-back-logs.XXXXXX")"

# A fetched copy against its sidecar and the upload job's list, then noted as
# checked, with its size, which the feeds name.
check_copy() {
  local whose="$1" place="$2" dir="$3" name="$4" line
  (cd "$dir" && shasum -a 256 -c "$name.sha256")
  line="$(cd "$dir" && shasum -a 256 "$name")"
  grep -qxF -- "$line" "$EXPECTED" \
    || { echo "::error title=A copy differs::$whose $name is not the file the upload job uploaded." >&2; exit 1; }
  echo "$place ${line%% *} $(wc -c < "$dir/$name" | tr -d ' ') $name" >> "$LOGS/$place.checked"
}

# This part's copies on a place and their sidecars, keyless. The Mac's stay for
# its gates and the feeds; the other machine deletes each once checked, since
# together they would fill a hosted machine's disk.
keyless() {
  local whose="$1" place="$2" base="$3" dir="$4" NAMES NAME
  rm -rf "$dir" && mkdir -p "$dir"
  NAMES="$(copies "$PART" "$place")"
  [[ -n "$NAMES" ]] || return 0
  while IFS= read -r NAME; do
    "$FETCH" "$base/$NAME" "$dir/$NAME"
    "$FETCH" "$base/$NAME.sha256" "$dir/$NAME.sha256"
    check_copy "$whose" "$place" "$dir" "$NAME"
    [[ "$PART" == mac ]] || rm -f "$dir/$NAME"
  done <<< "$NAMES"
  echo "fetched back without a credential: $(wc -l <<< "$NAMES" | tr -d ' ') files"
}

gate_zip() {
  local zip="$1" extract="$2"
  rm -rf "$extract" && mkdir -p "$extract"
  ditto -x -k "$zip" "$extract"
  scripts/verify-app.sh "$extract/$APP_NAME" --signed --gatekeeper
  scripts/check-app-launch.sh "$extract/$APP_NAME" "$VERSION"
}

# The recipes rendered again from the record's packages must be the ones
# fetched, and give the manifest the tap writer and the feeds read.
lay_out_linux() {
  local DIR="$1" PACKAGES="$RUNNER_TEMP/recorded-packages" LINUX="$RUNNER_TEMP/linux-release" NAME
  rm -rf "$PACKAGES" "$LINUX" && mkdir -p "$PACKAGES"
  while IFS= read -r NAME; do
    case "$NAME" in *.deb | *.rpm | *.AppImage) ln "$DIR/$NAME" "$PACKAGES/" ;; esac
  done < "$RUNNER_TEMP/expected/linux.txt"
  node scripts/linux-recipes.ts release --version "$VERSION" --packages "$PACKAGES" --out "$LINUX" >/dev/null
  diff "$LINUX/assets.txt" "$RUNNER_TEMP/expected/linux.txt"
  while IFS= read -r NAME; do cmp "$LINUX/$NAME" "$DIR/$NAME"; done < "$LINUX/assets.txt"
  cp "$LINUX/manifest.json" "$LINUX/SHA256SUMS" "$OUT/"
}

check_record() {
  local DIR="$RUNNER_TEMP/recorded-verify" NAMES NAME
  rm -rf "$DIR" && mkdir -p "$DIR"
  NAMES="$(copies "$PART" record)"
  while IFS= read -r NAME; do
    GH_TOKEN="$RECORD_TOKEN" gh release download "$TAG_NAME" --repo "$GITHUB_REPOSITORY" --pattern "$NAME" --pattern "$NAME.sha256" --dir "$DIR"
    check_copy "The record's" record "$DIR" "$NAME"
  done <<< "$NAMES"
  if [[ "$PART" == mac ]]; then
    gate_zip "$DIR/$ZIP_NAME" "$RUNNER_TEMP/recorded-extract"
    [[ ! -f "$DIR/$DMG_NAME" ]] || scripts/verify-mac-dmg.sh "$DIR/$DMG_NAME" "$DIR/$ZIP_NAME" "$VERSION"
  else
    lay_out_linux "$DIR"
  fi
  echo "fetched back and checked from the record: $(wc -l <<< "$NAMES" | tr -d ' ') files"
}

# Neither the installer nor the updater requires a GitHub sign-in.
check_cloudflare() {
  local DIR="$RUNNER_TEMP/public-verify"
  keyless "Cloudflare's" cloudflare "${DOWNLOAD_URL%/*}" "$DIR"
  [[ "$PART" == mac ]] || return 0
  gate_zip "$DIR/$ZIP_NAME" "$RUNNER_TEMP/public-extract"
  scripts/verify-mac-dmg.sh "$DIR/$DMG_NAME" "$DIR/$ZIP_NAME" "$VERSION"
}

# The unauthenticated GET the cask performs, so a private, missing or
# altered asset fails the release before the tap learns of it.
check_tap() {
  local DIR="$RUNNER_TEMP/homebrew-verify"
  keyless "The tap's" tap "${TAP_DOWNLOAD_URL%/*}" "$DIR"
  [[ "$PART" == mac ]] || return 0
  gate_zip "$DIR/$ZIP_NAME" "$RUNNER_TEMP/homebrew-extract"
}

check_old_tap() {
  keyless "Firstmate 3000's" old-tap "${OLD_DOWNLOAD_URL%/*}" "$RUNNER_TEMP/old-public-verify"
}

STARTED=$SECONDS
PIDS=()
for PLACE in "$@"; do
  (
    trap 'echo "$((SECONDS - STARTED))" > "$LOGS/$PLACE.took"' EXIT
    "check_${PLACE//-/_}"
  ) > "$LOGS/$PLACE.log" 2>&1 &
  PIDS+=("$!")
done

FAILED=()
ENDED=()
for AT in "${!PIDS[@]}"; do
  PLACE="${*:AT+1:1}"
  if wait "${PIDS[$AT]}"; then OUTCOME=passed; else OUTCOME=failed; FAILED+=("$PLACE"); fi
  echo "$PLACE=$OUTCOME" >> "${GITHUB_OUTPUT:-/dev/null}"
  ENDED+=("$PLACE: $OUTCOME after $(cat "$LOGS/$PLACE.took" 2>/dev/null || echo '?')s")
done
for PLACE in "$@"; do
  echo "::group::$PLACE"
  cat "$LOGS/$PLACE.log"
  echo "::endgroup::"
done
printf '%s\n' "${ENDED[@]}"
CHECKED="$(for PLACE in "$@"; do [[ ! -f "$LOGS/$PLACE.checked" ]] || cat "$LOGS/$PLACE.checked"; done)"
rm -rf "$LOGS"
if ((${#FAILED[@]} > 0)); then
  echo "::error title=A place's copies failed their check::fetch-back-copies: ${FAILED[*]} failed; nothing moves until every place's copies pass." >&2
  exit 1
fi
# Written only once every place passed, so a list never stands for a failed check.
echo "$CHECKED" > "$OUT/checked.txt"
echo "fetch-back-copies: every copy on $* this machine checks passed, checked at once in $((SECONDS - STARTED))s"
