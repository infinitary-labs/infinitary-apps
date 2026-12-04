## Intent

Captain: "i want a system to be about to authenticate via agents." An agent can mint a Claude setup token for the pool on the captain's behalf, so a token is never pasted by hand. A friend needs setting up on Infinitary right away using this fork's setup-token pool.

## What a person sees

- A new command, `node scripts/mint-setup-token.ts --account <name> --pool-dir <folder> [--settings <file>]`. It prints a sign-in address; the person signs in in their browser (and types a code here if the page shows one). It then prints `kept <name>'s token in <file>`.
- The token file is mode 600 in a mode 700 folder. With `--settings`, the account is added to the run's `claudeTokenPool`.
- The token never appears in output, logs, arguments, commits or this page.
- The app itself looks and behaves the same. A new page, `docs/agent-authentication.md`, holds the design note and the agent runbook.

## Evidence (behavior, no screens)

```mermaid
flowchart LR
  A[Before: person runs claude setup-token, copies the token, saves a file by hand] --> B[After: agent runs mint-setup-token]
  B --> C[person signs in in the browser]
  C --> D[token kept in a mode 600 file, entry added to claudeTokenPool]
```

Real driver run against a stand-in `claude` (no real sign-in was started):

```
$ node scripts/mint-setup-token.ts --account mel --pool-dir <pool> --settings <settings.json> --claude <fake-claude>
minting a setup token for mel
sign in at: https://claude.example/oauth?x=1
kept mel's token in <pool>/mel.token (digest e1609f87fdd81d11)
exit 0      # file mode -rw-------, token string absent from stdout and stderr
```

`tests/setup-token-mint.test.ts`: 7 tests with a fake token source, passing three runs in a row.

## Alternatives not built

- Driving the browser sign-in through the interceptor vault.
- A Settings button for the same flow.
- Token refresh and rotation.

## Repo rule or app change

Repo rule (how we work in this fork): a script, a runbook and a test. No change to what the app serves to users.
