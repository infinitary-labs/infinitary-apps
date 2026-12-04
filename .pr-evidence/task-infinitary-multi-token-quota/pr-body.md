## In plain words

A computer that runs Infinitary from a command (`Infinitary run`, started in a terminal or at boot) can now be given several Claude setup tokens instead of one, and it runs each turn on the account that has the most allowance left.
Nothing changes for the app a person opens from the Dock: this is opt-in and reads only a settings file that a command names.

The settings file gets one new key, `claudeTokenPool`.
It lists each account with the path of a file that holds that account's token (the token itself is never written in the settings file, and a file that holds one is refused without echoing it).
It can also name one place that keeps a current reading of every account's allowance: a web address or a file path with `{account}` in it.
Infinitary reads that saved reading and never asks Claude for the allowance itself, so one computer can do the measuring for the rest.

What a person sees:
- A turn runs on the account with the most allowance left, in the window that stops it first. An account known to be spent is passed over while another has anything left.
- The account's allowance row says how old its reading is, and marks it stale when it is old.
- If the place that keeps the reading is down, turns are not held: the last reading stays in use, and past six hours the account reads as unmetered (not "plenty left" and not "spent").
- A plain `http:` address is refused unless the settings say it is meant, since a snapshot on a private network is often not served over TLS.

No screen, route or output file changes shape. The account row gains a line of text.

This pull request sits on top of "fix(core): keep the terminal's Claude token for the Claude client" (https://github.com/trillium/infinitary-apps/pull/2), which sits on top of "fix(claude): clear a refused Claude login on sign-in and add setup-token and quota-source support" (https://github.com/trillium/infinitary-apps/pull/1), and shows only its own two commits.

## Before and after

```mermaid
flowchart LR
  subgraph before["Before"]
    b1["Run has one setup token, or none"] --> b2["Every turn runs on that one account"]
    b2 --> b3["Its allowance runs out: turns stop until it resets, even if another account has plenty"]
  end
  subgraph after["After"]
    a1["Settings file: claudeTokenPool, a token file per account"] --> a2["Asks the one place that keeps each account's allowance, through a cache"]
    a2 --> a3["Runs the turn on the account with the most left"]
    a2 -. "place is down" .-> a4["Keeps the last reading; past six hours reads as unmetered; a turn is never held"]
    a3 --> a5["Never asks Claude for the allowance itself"]
  end
```

## Proof

The new tests use made-up tokens and a stand-in place for the snapshot, so no real login, Keychain item or network request is involved.
40 of the 49 tests in the three files fail on the commit that adds them, with the source unchanged, and all 50 pass with the change.
The change's own commit also formats those test files and adds one test (a pool beside a setup token command is refused); it weakens, skips and deletes none.
The wider run of `src/core/quota`, `src/core/claude` and `src/main/runSettings` passes: 933 passed, 4 skipped, none failed.

![The quota pool tests: 40 of 49 fail before the change, all 50 pass after it](https://github.com/trillium/infinitary-apps/blob/fm/task-infinitary-multi-token-quota/.pr-evidence/task-infinitary-multi-token-quota/quota-pool-before-after.png?raw=true)

## Not proven

- It is not run against a real Claude account or a real snapshot server. No real token, login, Keychain item or installed app was touched.
- Which account the vendor treats as the one with the most left is only as good as the reading the place serves.
- A turn that lands on a different account than the last one starts its prompt cache over; nothing keeps a turn on an account across picks.
- Documented in `docs/quota.md` ("A snapshot another machine keeps"), `docs/claude-client.md` ("A pool of setup tokens") and `docs/run.md`.
