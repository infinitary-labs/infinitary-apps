# Rebuilding the local app without losing setup

`scripts/rebuild.sh` rebuilds and installs the local app and proves the person's setup survived it.
It is run by the person, never by a crewmate: it builds with `pnpm package:mac`, which signs with this Mac's real material (`docs/local-code-signing.md`).

## The command

```
scripts/rebuild.sh [--profile dev|release] [--dry-run] [--seed-dev-from-release] [--app <bundle>] [--skip-build]
scripts/rebuild.sh --profile dev --verify <snapshot folder>
```

`--profile dev` (the default) builds `Infinitary Dev.app` and installs it to `/Applications`.
`--profile release` never builds: the release is packaged by the release workflow, so it takes the bundle to install through `--app`.
`--install-dir`, `--app-support` and `--backup-root` move the three places for a rehearsal on a scratch home; `tests/rebuild.test.ts` does exactly that.

In order:

1. It refuses while the app is open on the profile (Chromium's `SingletonLock` names a live process), so a database is never copied mid-write.
2. It snapshots the profile's config with `ditto` into `~/infinitary-backups/<profile>/<time>/config`, mode 700, and writes `manifest.sha256` there (a hash and a path per file, mode 600).
   It copies file by file, leaving out Chromium's `Singleton*` entries (they vanish while an app runs and make a whole-folder copy abort), then hashes every file of the copy against its source and stops with exit status 4, naming each file that differs or is missing, before anything is built.
3. With `--seed-dev-from-release` it seeds the dev profile (below).
4. It builds, then installs the bundle through a staged copy, keeping the old one as `<App>.app.bak-<time>` beside it.
5. It checks every file in the manifest against the profile.
   A file that is missing, or changed other than by the app's own writes, stops the run with exit status 3 and prints the exact `ditto` command that puts the snapshot back.
   Nothing is deleted, the snapshot included.
6. `--verify <snapshot folder>` repeats that check later, after the app has been opened once.

`--dry-run` prints the plan, including what the seed would copy, and writes nothing.
The script prints paths and counts, never a file's contents.

## What counts as config

`accounts`, `auth`, `devices` (keys, certificates, host trust), `secrets`, `forges`, `integrations`, `knowledge`, `phone-door`, `firstmate.db` with its write-ahead log, `saved-data-format.json`, `start-at-login.json`, `key-reminders.json` and `update-channel.json` (`CONFIG_ITEMS` in the script).
Caches, locks, logs, sockets and the git working copies stay out.
The app's own writes (`VOLATILE_PATHS`: the database files and the push records) are noted when they differ, never fatal.

## Seeding the dev profile

The release and dev bundles keep separate folders, `infinitary` and `infinitary-dev` (`src/shared/userDataFolders.ts`), and nothing copies between them, so a new dev bundle starts on the welcome screen with no computers or accounts.
`--seed-dev-from-release` copies `devices/`, `accounts/` and `auth/` from the release folder into the dev folder, each only when the dev folder has none of its own, and says which it kept.
It never overwrites.
To take the release's copies over a dev folder that has its own, add `--seed-replace`: the dev folder's own entry is moved into the snapshot's `displaced/` folder first, so nothing is deleted and it can be moved back.
On this Mac the dev profile already has `accounts/` and `auth/`, so `--seed-dev-from-release --seed-replace` is what brings the release's accounts over.
The dev app then holds the same first-mate key and sign-ins as the release app, and the two share that identity.

## What can reset a profile

Reading the build and start paths found one thing that deletes a profile's saved data: Reset Infinitary (`docs/reset.md`), which only the window's page can start and which asks the system's own confirmation first.
The rest does not:

- `electron-builder*.yml` and the afterPack and signing hooks name no data folder, and the Windows uninstaller sets `deleteAppDataOnUninstall: false`; `tests/rebuild.test.ts` holds both.
- The one-time move copies a Firstmate 3000 folder into the new one and marks the older one retired, never removing it (`docs/saved-data-compatibility.md`).
- `runFlavor` decides which folder a bundle opens from its stamped `package.json`, and an unreadable stamp reads as the release, so a bundle can open the wrong folder but never clears one.
- The Infinitary could not start screen resets only when the person chooses it.

So an empty dev profile after a rebuild is the folders being separate, which the seed above answers; nothing in the build clears it.
