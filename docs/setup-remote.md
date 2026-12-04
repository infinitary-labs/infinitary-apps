# Setting up a Mac over ssh

`scripts/setup-remote.sh` sets Infinitary up on a Mac you can already reach with ssh, such as one on your tailnet: it installs a build, keeps a pool of Claude setup tokens for it, starts it and checks that it runs.
It is a repo rule for how we set up our own machines, not an app change; it adds nothing to what users see.

## Use

```sh
scripts/setup-remote.sh --tokens ~/friend-tokens.txt friend-mac
scripts/setup-remote.sh --dry-run --app dist/mac-arm64/Infinitary.app friend-mac
```

`HOST` is a tailnet name or `user@name`, reached with the ssh keys this computer already has; the script never asks for a password.

- `--app PATH`: the build, an Infinitary `.app` folder or a `.zip` of one.
  With none, the newest build in this checkout's `dist/` for the target's architecture.
- `--tokens FILE`: Claude setup tokens, one `name token` per line, `#` for a comment.
  A name holds letters, digits, dot, dash and underscore.
- `--apps-dir DIR`: where the app goes on the target (default `/Applications`).
- `--config-dir DIR`: where the tokens and the run's settings file go on the target (default `~/.infinitary-setup`).
- `--no-launch`: install and configure without starting the app.
- `--quit-running`: quit a running copy before replacing it; without it a running copy stops the install.
- `--ssh-option OPT`: an extra `ssh -o` option.
- `--dry-run`: print each step and change nothing; it contacts no computer.

Exit codes: 0 done, 1 refused or failed with the reason printed, 2 usage, 3 installed but the app's process is not running yet.

## What it does, in order

1. Reaches the target over ssh and refuses, with the reason, if it cannot, or if it does not run macOS on arm64 or x86_64.
2. Chooses the build and refuses a build that lacks the target's architecture.
3. Copies it to the config folder's `incoming/` over ssh (`rsync`, or a pipe for a zip).
4. Installs it into the apps folder.
   A copy that is already the same build (same `Info.plist` and `app.asar`) is left alone, so a second run changes nothing.
   Otherwise the existing bundle becomes `<name>.app.bak`, replacing an older `.bak`.
   It uses no sudo: a folder the target's user cannot write is a refusal.
5. Removes `com.apple.quarantine` from the installed bundle, so Gatekeeper does not block an unsigned local build, and says whether it found the mark.
6. With `--tokens`, writes each token to `<config>/tokens/<name>` (mode 600, folder 700) and `<config>/run-settings.json`, a run settings file whose `claudeTokenPool` names those files (`docs/run.md`, "A settings file"; `docs/claude-client.md`, "A pool of setup tokens").
   A token reaches the target only on ssh's standard input: never in a command line, a file here, the output or the script's own messages, and a bad line in the tokens file is named by number, never shown.
   Without `--tokens` an earlier run settings file is kept.
7. Starts the app: `<app> start-at-boot --settings <run settings file>` when there is a pool (the same login agent the app writes itself, `docs/run.md`, "Starting at boot"), else `open`.
8. Verifies: reads the installed version and waits up to twenty seconds for the app's process.

## What it never touches

It writes only inside the apps folder and its own config folder.
It never reads or writes the app's own data folder, so accounts a person added in Settings, saved sessions and settings stay as the app keeps them.
A re-run rewrites the token files and run settings file only where they differ, and keeps tokens for names that are no longer in the file (it never deletes one).
The run settings file lists the tokens in the file you pass last; a name left out stops being in the pool.

## Limits

The pool needs a Claude Code client on the target: the script warns when it finds none in the usual folders, and does not install one.
The app's login agent starts only in a logged-in session; where nobody is logged in the process check reports exit 3 and the app starts at the next login.
A token pool in a run settings file keeps Settings' own accounts out of the way on that computer (`docs/claude-accounts.md`, "A run's settings file").

`scripts/setup-remote.sh --dry-run` and `shellcheck` need no target; the real steps were exercised against a stand-in app bundle over `ssh localhost` with `--apps-dir`, `--config-dir` and `--no-launch` set to scratch folders.
