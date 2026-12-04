## In plain words

If you start Claude in Terminal with a long-lived sign-in token set in your shell's startup file (`CLAUDE_CODE_OAUTH_TOKEN`), Claude runs on that token and never reads the Mac's saved login.
Infinitary threw that token away, and an Infinitary started from the Dock or at login never had it.
Its Claude client then ran on the login saved in the Mac's Keychain, which can belong to a different organization, and Claude refused it (`oauth_not_allowed_for_organization`).
The first mate then said "Claude is not answering your first mate right now".

After this change Infinitary's Claude client runs on the login your own `claude` runs on.
It takes the token its launch carries, or else the one your interactive shell exports, read once when the app starts, the same time it reads your search path.
Every other saved credential, the address Claude is sent to and the config folder are still removed, and a Claude setup token set for an account still wins over it.
A run started with a settings file asks no shell, so it carries no token.
The token is never written to a log.

What a person sees: the first mate's Claude answers run on the same login as their own `claude`, instead of being refused on the Keychain login.
No screen, route or output file changes shape.

This pull request sits on top of the open pull request "fix(claude): clear a refused Claude login on sign-in and add setup-token and quota-source support" (https://github.com/trillium/infinitary-apps/pull/1) and shows only its own two commits.

## Before and after

```mermaid
flowchart LR
  subgraph before["Before"]
    b1["Terminal: your token is set"] --> b2["Claude in Terminal runs on it"]
    b3["Infinitary starts from the Dock or at login: no token in its environment"] --> b4["Client runs on the Keychain login"]
    b4 --> b5["Another organization: refused, 403"]
    b5 --> b6["First mate: Claude is not answering"]
  end
  subgraph after["After"]
    a1["Infinitary starts: asks your interactive shell once"] --> a2["Keeps the token it carries, or the one your shell exports"]
    a2 --> a3["Client runs on the same login as your own claude"]
    a3 --> a4["Answered: requests flow"]
    a5["A setup token set for the account"] --> a6["Still wins over it"]
  end
```

## Proof

The new test file drives real stand-in login shells and a stand-in Claude client with made-up tokens.
It reads no login, touches no Keychain item and sends nothing over the network.
Five of its eight tests fail on the commit that adds them, with the source unchanged, and all eight pass with the change.

![The terminal-token tests: 5 of 8 fail before the change, all 8 pass after it](https://github.com/trillium/infinitary-apps/blob/fm/task-infinitary-token-keeping/.pr-evidence/task-infinitary-token-keeping/token-test-before-after.png?raw=true)

## Not proven

- The fix is not run against a real Claude login. The captain's own token, the Keychain and the installed app were not touched.
- The Dock and launchd start is replayed in a test with stand-in login shells and a stand-in client, not by a live launchd start.
- Two older assertions that pinned the old removal of the token are reversed, on the captain's direction: `claudeEnvFor strips ambient credentials` in `claudeCli.test.ts` and `a one-shot with no program` in `claudeSetupToken.test.ts`.
- The token is held in memory for the life of the app (`LoginPathCapture.claudeKeys`), as the header keys already are.

---
