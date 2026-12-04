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

## What it does not do

- It does not type a password or drive the browser: a browser sign-in is the person's step.
  Driving it through a password vault is a larger design, left for the captain to choose.
- It does not call Claude's OAuth endpoints directly; the client's own `setup-token` stays the only issuer.
- It does not refresh or rotate tokens, and it does not test one; Test and save in Settings does (`docs/claude-accounts.md`).
