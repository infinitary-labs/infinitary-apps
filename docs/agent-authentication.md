# Agent-assisted authentication

An agent can mint a Claude setup token for the pool, so a person never pastes one by hand.
The person still signs in to Claude in their own browser; the agent drives everything around that step and never sees a password.
This is a repo rule (how we work here), not an app change: the app reads the pool exactly as before.

## How accounts and tokens arrive

- **The app's own accounts.**
  Settings → Intelligence adds a setup token pasted, read from a file, or printed by a program (`docs/claude-accounts.md`); a pasted one is kept in protected secrets.
- **A run's settings file.**
  `claudeSetupTokenCommand` names one program that prints a token, and `claudeTokenPool` names several token files beside their accounts (`docs/run.md`; `docs/claude-client.md`, "A pool of setup tokens").
  The settings file holds a path, never a token.
- **Where a token comes from.**
  `claude setup-token` prints a long-lived token after a browser sign-in.
  Until now a person ran it, copied the token and saved it into a file by hand.
- **What the app never does.**
  It strips `CLAUDE_CODE_OAUTH_TOKEN` from every client's environment but the one a launch hands it, and a test never starts a real sign-in (`docs/claude-client.md`).

## The slice

`scripts/mint-setup-token.ts` runs `claude setup-token` for a named account and keeps the token for the pool:

```sh
node scripts/mint-setup-token.ts --account <name> --pool-dir <full path> [--settings <file>] [--claude <path>] [--timeout <seconds>]
```

- It runs the client on a terminal of its own (`script`), in a throwaway login folder, with no ambient Anthropic variables.
  No existing login or settings folder is read or changed.
- It prints the sign-in address to its error output and waits.
  The person signs in in the browser; a code the page shows is typed into this command's input and relayed.
- The token is read from the client's output in memory only, once whitespace follows it or the output ends (never a cut-short token), and written to `<pool-dir>/<name>.token` (a file of mode 600 in a folder of mode 700, renamed into place).
  It is never printed, never in an argument list, never in an error message; a progress line names the file and a 16-digit digest.
- With `--settings`, it adds `{ "account", "file" }` to the file's `claudeTokenPool.tokens` (replacing the same account).
  Without it, the entry is printed for the person to add.
  A settings file that names `claudeSetupTokenCommand` is refused: a run names the program or the pool, never both.
- Exit 0 means kept, 1 means no token was minted, 2 means a bad argument.

`scripts/setup-token-mint.ts` holds everything but the child process; `tests/setup-token-mint.test.ts` runs it against a fake token source and a made-up token.

## Runbook: an agent signs an account in

1. Ask the person which account name the token belongs to, and which folder holds the pool (for example `~/.config/claude-tokens`).
2. Run the command above in the background with `--settings` set to the run's settings file when the person wants it added.
3. Read its error output for `sign in at: <address>` and give the person the address; if the client's page asks for a code, relay the code the person gives you into the command's input.
4. Wait for `kept <name>'s token in <file>`.
   The person is the only one who types a password.
5. Confirm with `ls -l <file>`: the mode is `-rw-------`.
   Never `cat` the file or paste its contents anywhere.
6. Restart the run so it reads the pool, or, for Settings accounts, add the file there.

Never put a token in a commit, a pull request, a log, a message or an argument list.
If the command prints anything that looks like a token, stop and tell the person to revoke it.

## Runbook: a first mate keeps the tokens

A first mate can place, check and send setup tokens with no Infinitary window, because the app already reads a folder of them (`docs/claude-client.md`, "A folder of setup tokens"): every `<account>.token` in `~/.config/claude-tokens/` that is the person's own, mode 600 and holds one token, listed again at every pick, so nothing needs a restart.
`scripts/claude-token.ts` is the command-line way to keep that folder.
This is a repo rule (how we work here), not an app change.

```sh
node scripts/claude-token.ts add <account> [--file <path>]     # the token on standard input
node scripts/claude-token.ts list
node scripts/claude-token.ts check <account>
node scripts/claude-token.ts remove <account>
node scripts/claude-token.ts send (<account> | --all) --to <host> [--to <host> ...] [--remote-folder <path>] [--ssh-option <opt>]
```

`--folder <full path>` names another folder than the default; `scripts/setup-token-folder.ts` holds everything but the argument reading.

- **add.**
  The token comes from standard input or `--file`, never an argument, and a terminal is refused rather than waited on.
  It refuses a bad account name (`checkAccountName`), more than one word and a value that is not a setup token (`isSetupTokenShape`), all from `scripts/setup-token-mint.ts`, the same checks the guided mint uses, and writes nothing.
  It writes `<account>.token` at mode 600 in a folder of mode 700, renamed into place (`storeToken`), and says added, replaced or unchanged.
- **list.**
  Each token file by account with a 16-digit fingerprint and whether the app would use it; a file the app passes over (a link, not the person's, open to others, no token in it) is named with its reason.
  `tests/claude-token.test.ts` holds this listing to the same answers as the app's own scan (`scanTokenFolder`).
- **check.**
  Says whether the running app will pick the token up and, when not, why: the file is passed over, the folder is not the app's (it reads the default unless its run settings name `claudeTokenFolder`), or `~/.infinitary-setup/run-settings.json` names a `claudeTokenPool` or `claudeSetupTokenCommand`, which comes before the folder (`scripts/setup-remote.sh` writes such a pool).
  It also says whether Infinitary is running here: it lists the folder within thirty seconds, or reads it when it starts.
  Exit 0 means picked up, 1 not.
- **remove.**
  Deletes that one `<account>.token`; exit 1 when there was none.
- **send.**
  Copies tokens from the folder to the folder of each `--to` host, a tailnet name or `user@name` reached over ssh with the keys already on this computer (`BatchMode`, never a password), the way `scripts/setup-remote.sh` reaches a Mac (`docs/setup-remote.md`).
  The account and token travel on ssh's standard input to a short `sh` program that has neither in its command; it checks the name and token as this side does, writes mode 600 renamed into place, and says written or unchanged, the mode, the folder, whether a pool in its run settings would come first and whether Infinitary runs there.
  A host that is an option, or a folder that is not a full path, is refused.
  The app's own device pairing (`docs/devices.md`) is not used: it needs a running app on both ends and carries the first mate's work, not a token kept in a person's own files.

What is printed names an account, a fingerprint, a mode and a folder, never a value; an ssh failure prints only that the token was not confirmed.
Exit 0 means done, 1 refused or failed, 2 a bad argument.

1. Get the token on standard input from where the person keeps it, or mint one above.
2. Run `add <account>` with it piped in; read the fingerprint and the pick-up lines.
3. Run `check <account>` and fix what it names.
4. Run `send <account> --to <host>` for each other computer the person is signed in on; a host without ssh keys set up is the person's to set up, not yours.
5. Confirm with `list` here, and `ssh <host> ls -l <folder>` there: the mode is `-rw-------`.

Never put a token in an argument list, a commit, a log or a message.

## What it does not do

- It does not type a password or drive the browser: a browser sign-in is the person's step.
  Driving it through a password vault is a larger design, left for the captain to choose.
- It does not call Claude's OAuth endpoints directly; the client's own `setup-token` stays the only issuer.
- It does not refresh or rotate tokens, and it does not test one; Test and save in Settings does (`docs/claude-accounts.md`).
