#!/bin/bash
# rebuild.sh - rebuild and install the app without losing the person's setup
# (docs/rebuild.md). One command: it snapshots the target profile's config,
# builds and installs the bundle keeping the old one as a .bak, then checks
# every config file is still there and stops loudly, printing the exact
# restore command, if one is missing or changed. It never deletes anything.
#
# usage: scripts/rebuild.sh [--profile release|dev] [--dry-run]
#          [--seed-dev-from-release [--seed-replace]] [--app <bundle>] [--skip-build]
#          [--install-dir <dir>] [--app-support <dir>] [--backup-root <dir>]
#        scripts/rebuild.sh --verify <backup-dir> [--profile ...] [--app-support <dir>]
#
# Secrets are never printed: the script names paths and counts, never a
# file's contents. The one thing that changes a profile is --seed-dev-from-release,
# which only copies a folder that is absent from the dev profile.
set -euo pipefail

PROFILE="dev"
DRY_RUN=0
SEED=0
SEED_REPLACE=0
SKIP_BUILD=0
APP_ARG=""
VERIFY_DIR=""
INSTALL_DIR="/Applications"
APP_SUPPORT="${HOME}/Library/Application Support"
BACKUP_ROOT="${HOME}/infinitary-backups"

# Mirrors src/shared/userDataFolders.ts; tests/rebuild.test.ts holds the two in step.
RELEASE_FOLDER="infinitary"
DEV_FOLDER="infinitary-dev"

# What counts as the person's config: everything the app keeps that cannot be
# made again. Caches, locks, logs, sockets and git working copies stay out.
CONFIG_ITEMS="accounts auth devices secrets forges integrations knowledge phone-door firstmate.db firstmate.db-wal firstmate.db-shm saved-data-format.json start-at-login.json key-reminders.json update-channel.json"
# The seed copies only these, and only the ones the dev profile lacks.
SEED_ITEMS="devices accounts auth"
# What the app itself rewrites in normal use: a change here is noted, never fatal.
# Anything else changing, or any file going missing, is fatal.
VOLATILE_PATHS="firstmate.db firstmate.db-wal firstmate.db-shm saved-data-format.json key-reminders.json devices/push-letters.json devices/push-withdrawals.json devices/pushes.json devices/reached.json"

fail() {
  echo "rebuild: $1" >&2
  exit 1
}

say() {
  echo "rebuild: $1"
}

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --seed-dev-from-release) SEED=1; shift ;;
    --seed-replace) SEED_REPLACE=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --app) APP_ARG="${2:-}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:-}"; shift 2 ;;
    --app-support) APP_SUPPORT="${2:-}"; shift 2 ;;
    --backup-root) BACKUP_ROOT="${2:-}"; shift 2 ;;
    --verify) VERIFY_DIR="${2:-}"; shift 2 ;;
    -h | --help) usage 0 ;;
    *) echo "rebuild: unknown option $1" >&2; usage 2 ;;
  esac
done

case "$PROFILE" in
  release) FOLDER="$RELEASE_FOLDER"; PRODUCT="Infinitary" ;;
  dev) FOLDER="$DEV_FOLDER"; PRODUCT="Infinitary Dev" ;;
  *) fail "--profile must be release or dev, not '$PROFILE'" ;;
esac
PROFILE_DIR="$APP_SUPPORT/$FOLDER"
RELEASE_DIR="$APP_SUPPORT/$RELEASE_FOLDER"
[[ "$SEED_REPLACE" -eq 0 || "$SEED" -eq 1 ]] || fail "--seed-replace goes with --seed-dev-from-release"
[[ "$SEED" -eq 0 || "$PROFILE" == "dev" ]] || fail "--seed-dev-from-release only seeds the dev profile; use --profile dev"

REPO="$(cd "$(dirname "$0")/.." && pwd -P)"

copy_tree() { # copy_tree <from> <to>: keeps modes, times and links; never deletes
  if command -v ditto >/dev/null 2>&1; then ditto "$1" "$2"; else mkdir -p "$2" && cp -Rp "$1/." "$2/"; fi
}

copy_item() { # copy_item <from> <to>: a file or a folder
  if [[ -d "$1" ]]; then copy_tree "$1" "$2"; else
    mkdir -p "$(dirname "$2")"
    cp -p "$1" "$2"
  fi
}

# snapshot_item <from> <to>: copies regular files and links only, one at a time,
# skipping Chromium's Singleton* entries (sockets and locks that vanish while an
# app runs and make a whole-folder ditto abort half way) and anything else that
# is not a plain file.
snapshot_item() {
  local path rel
  if [[ ! -d "$1" ]]; then
    mkdir -p "$(dirname "$2")"
    cp -p "$1" "$2"
    return
  fi
  mkdir -p "$2"
  while IFS= read -r -d '' path; do
    rel="${path#"$1"/}"
    mkdir -p "$2/$(dirname "$rel")"
    if command -v ditto >/dev/null 2>&1; then ditto "$path" "$2/$rel"; else cp -p "$path" "$2/$rel"; fi
  done < <(find -H "$1" -type f ! -name 'Singleton*' -print0)
}

hash_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi
}

is_volatile() {
  local p
  for p in $VOLATILE_PATHS; do [[ "$1" == "$p" ]] && return 0; done
  return 1
}

# The profile is open when Chromium's SingletonLock names a live process
# (<host>-<pid>). Copying a database while its app writes it tears it.
profile_open() {
  local target pid
  target="$(readlink "$1/SingletonLock" 2>/dev/null || true)"
  [[ -n "$target" ]] || return 1
  pid="${target##*-}"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

# manifest_of <profile> <out>: "<sha256>  <relative path>" for each config file present.
manifest_of() {
  local item path
  : >"$2"
  for item in $CONFIG_ITEMS; do
    [[ -e "$1/$item" ]] || continue
    if [[ -d "$1/$item" ]]; then
      while IFS= read -r -d '' path; do
        printf '%s  %s\n' "$(hash_of "$path")" "${path#"$1"/}" >>"$2"
      done < <(find -H "$1/$item" -type f ! -name 'Singleton*' -print0 | sort -z)
    else
      printf '%s  %s\n' "$(hash_of "$1/$item")" "$item" >>"$2"
    fi
  done
}

# compare <profile> <manifest>: prints findings, returns 1 when a file is missing or wrongly changed.
compare() {
  local line want rel got bad=0 noted=0 checked=0
  while IFS= read -r line; do
    want="${line%%  *}"
    rel="${line#*  }"
    checked=$((checked + 1))
    if [[ ! -f "$1/$rel" ]]; then
      echo "rebuild: MISSING  $rel" >&2
      bad=1
    else
      got="$(hash_of "$1/$rel")"
      if [[ "$got" != "$want" ]]; then
        if is_volatile "$rel"; then
          echo "rebuild: changed (the app's own writes)  $rel"
          noted=$((noted + 1))
        else
          echo "rebuild: CHANGED  $rel" >&2
          bad=1
        fi
      fi
    fi
  done <"$2"
  say "checked $checked config files, $noted changed by the app's own writes"
  return "$bad"
}

restore_command() { # restore_command <backup-dir>
  printf 'ditto %q %q\n' "$1/config" "$PROFILE_DIR"
}

stop_loudly() { # stop_loudly <backup-dir>
  {
    echo
    echo "rebuild: *** CONFIG LOST OR CHANGED - STOPPED. Nothing was deleted. ***"
    echo "rebuild: Quit the app, then put the snapshot back with:"
    echo
    echo "  $(restore_command "$1")"
    echo
    echo "rebuild: The snapshot is in $1 and is never removed by this script."
  } >&2
  exit 3
}

# --- verify an earlier snapshot (after the app has been opened) -------------
if [[ -n "$VERIFY_DIR" ]]; then
  [[ -f "$VERIFY_DIR/manifest.sha256" ]] || fail "no manifest.sha256 in $VERIFY_DIR"
  say "verifying $PROFILE_DIR against $VERIFY_DIR"
  compare "$PROFILE_DIR" "$VERIFY_DIR/manifest.sha256" || stop_loudly "$VERIFY_DIR"
  say "done: every config file in the snapshot is still there"
  exit 0
fi

# --- the plan ---------------------------------------------------------------
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/$PROFILE/$STAMP"
if [[ -n "$APP_ARG" ]]; then
  NEW_APP="$APP_ARG"
elif [[ "$PROFILE" == "dev" ]]; then
  NEW_APP=""
else
  fail "the release app is never built here (docs/local-code-signing.md); pass --app <path to the release Infinitary.app>, or --profile dev"
fi
TARGET_APP="$INSTALL_DIR/$PRODUCT.app"

say "profile    $PROFILE  ($PROFILE_DIR)"
say "snapshot   $BACKUP_DIR"
if [[ "$SKIP_BUILD" -eq 1 ]]; then say "build      skipped"; elif [[ -n "$NEW_APP" ]]; then say "build      none; installing $NEW_APP"; else say "build      pnpm package:mac, then install dist/mac*/$PRODUCT.app"; fi
say "install    $TARGET_APP (old bundle kept as $PRODUCT.app.bak-$STAMP)"
if [[ "$SEED" -eq 1 ]]; then
  for item in $SEED_ITEMS; do
    if [[ -e "$PROFILE_DIR/$item" && "$SEED_REPLACE" -eq 1 && -e "$RELEASE_DIR/$item" ]]; then say "seed       $item: dev's own moved aside into the snapshot, the release's copied in"
    elif [[ -e "$PROFILE_DIR/$item" ]]; then say "seed       $item: dev already has one, left alone (--seed-replace swaps it)"
    elif [[ -e "$RELEASE_DIR/$item" ]]; then say "seed       $item: copied from the release profile"
    else say "seed       $item: the release profile has none"; fi
  done
fi

if profile_open "$PROFILE_DIR"; then
  if [[ "$DRY_RUN" -eq 1 ]]; then say "warning    $PRODUCT is open on this profile; a real run refuses until it is quit"
  else fail "$PRODUCT is open on $PROFILE_DIR; quit it first so its database is not copied mid-write"; fi
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  say "dry run: nothing was written"
  exit 0
fi

# --- 1. snapshot ------------------------------------------------------------
umask 077
mkdir -p "$BACKUP_ROOT" "$BACKUP_ROOT/$PROFILE"
chmod 700 "$BACKUP_ROOT" "$BACKUP_ROOT/$PROFILE"
mkdir "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
mkdir "$BACKUP_DIR/config"
chmod 700 "$BACKUP_DIR/config"
copied=0
for item in $CONFIG_ITEMS; do
  [[ -e "$PROFILE_DIR/$item" ]] || continue
  snapshot_item "$PROFILE_DIR/$item" "$BACKUP_DIR/config/$item"
  copied=$((copied + 1))
done
manifest_of "$PROFILE_DIR" "$BACKUP_DIR/manifest.sha256"
chmod 600 "$BACKUP_DIR/manifest.sha256"
# The copy must hash the same as the source, or the snapshot is no safety net.
manifest_of "$BACKUP_DIR/config" "$BACKUP_DIR/.copy-manifest"
if ! cmp -s "$BACKUP_DIR/manifest.sha256" "$BACKUP_DIR/.copy-manifest"; then
  {
    echo "rebuild: *** SNAPSHOT DOES NOT MATCH ITS SOURCE - STOPPED BEFORE BUILDING. ***"
    echo "rebuild: files whose hash differs or that are absent from the copy:"
    diff "$BACKUP_DIR/manifest.sha256" "$BACKUP_DIR/.copy-manifest" | sed -n 's/^[<>] [0-9a-f]*  /  /p' | sort -u || true
    echo "rebuild: the partial snapshot is left in $BACKUP_DIR; nothing was built or installed."
  } >&2
  exit 4
fi
rm -f "$BACKUP_DIR/.copy-manifest"
say "snapshot done: $copied config items, $(wc -l <"$BACKUP_DIR/manifest.sha256" | tr -d ' ') files, manifest in $BACKUP_DIR"
if [[ "$copied" -eq 0 ]]; then say "note: this profile holds no config yet, so the check afterwards can only confirm nothing appears missing"; fi

# --- the seed (dev only, absent folders only, never overwriting) ------------
if [[ "$SEED" -eq 1 ]]; then
  [[ -d "$RELEASE_DIR" ]] || fail "no release profile at $RELEASE_DIR to seed from"
  if profile_open "$RELEASE_DIR"; then say "note: the release app is open; seeding copies only keys and sign-ins, which it does not rewrite"; fi
  mkdir -p "$PROFILE_DIR"
  for item in $SEED_ITEMS; do
    if [[ -e "$PROFILE_DIR/$item" && "$SEED_REPLACE" -eq 1 && -e "$RELEASE_DIR/$item" ]]; then
      # Moved, never deleted: the dev folder's own copy is kept in the snapshot's displaced/.
      mkdir -p "$BACKUP_DIR/displaced"
      mv "$PROFILE_DIR/$item" "$BACKUP_DIR/displaced/$item"
      copy_item "$RELEASE_DIR/$item" "$PROFILE_DIR/$item"
      say "seed: $item replaced by the release's; dev's own is in $BACKUP_DIR/displaced/$item"
    elif [[ -e "$PROFILE_DIR/$item" ]]; then say "seed: $item kept (dev already has one)"
    elif [[ -e "$RELEASE_DIR/$item" ]]; then
      copy_item "$RELEASE_DIR/$item" "$PROFILE_DIR/$item"
      say "seed: $item copied from the release profile"
    fi
  done
  # What the seed added is new config; take it into the manifest the check reads.
  manifest_of "$PROFILE_DIR" "$BACKUP_DIR/manifest.sha256"
fi

# --- 2. build and install ---------------------------------------------------
if [[ -z "$NEW_APP" && "$SKIP_BUILD" -eq 0 ]]; then
  say "building: pnpm package:mac"
  (cd "$REPO" && pnpm package:mac)
fi
if [[ -z "$NEW_APP" ]]; then
  NEW_APP="$(ls -dt "$REPO"/dist/mac*/"$PRODUCT.app" 2>/dev/null | head -n1 || true)"
fi
[[ -n "$NEW_APP" && -d "$NEW_APP" ]] || fail "no $PRODUCT.app to install (looked in dist/mac*/); nothing was installed, the snapshot is in $BACKUP_DIR"

mkdir -p "$INSTALL_DIR"
STAGED="$INSTALL_DIR/.$PRODUCT.app.incoming-$STAMP"
copy_tree "$NEW_APP" "$STAGED"
if [[ -d "$TARGET_APP" ]]; then
  mv "$TARGET_APP" "$TARGET_APP.bak-$STAMP"
  say "kept the old bundle as $TARGET_APP.bak-$STAMP"
fi
mv "$STAGED" "$TARGET_APP"
say "installed $TARGET_APP"

# --- 3. check the config is still there -------------------------------------
if compare "$PROFILE_DIR" "$BACKUP_DIR/manifest.sha256"; then
  say "done: install finished and every config file is where it was"
  say "after you open the app once, check again with: scripts/rebuild.sh --profile $PROFILE --verify '$BACKUP_DIR'"
else
  stop_loudly "$BACKUP_DIR"
fi
