## In plain words

A Claude Pro login that works in the `claude` command line could still leave Infinitary saying "Claude is not answering your first mate right now".
The app had written down "this login was refused" and kept that note after the person signed in again, even as the same account.
Until the note was cleared, no Claude request went out at all, so nothing could ever show the login was fine.

After this change a sign-in clears the note, a refusal that belongs to a turn that began before the sign-in is ignored, and a clean turn that began after the note clears it.
A real refusal from a turn that begins after the sign-in is still held.

The same change adds two things the captain asked for: a run can sign in with a Claude setup token, and a run can take the Claude allowance from a file or a program.

## Before and after

```mermaid
flowchart LR
  subgraph before["Before"]
    b1["Sign in"] --> b2["A turn that began earlier fails with a 403"]
    b2 --> b3["Recorded: refused"]
    b3 --> b4["Claude withheld: no request goes out"]
    b4 --> b5["Sign in again as the same account"]
    b5 --> b3
  end
  subgraph after["After"]
    a1["Sign in"] --> a2["A turn that began earlier fails with a 403"]
    a2 --> a3["Ignored: it is about the login just replaced"]
    a3 --> a4["Claude served: requests flow"]
    a5["A refusal from a turn that began after the sign-in"] --> a6["Held: a real refusal still stops requests"]
  end
```

## Proof

The proof command runs the Agent SDK's own Claude client in a throwaway home folder against a stub API on this computer.
It reads no login, starts no sign-in and sends nothing over the network.

![pnpm prove:refused-clears passing: a 403 refusal is held, clears on sign-in, and requests flow](https://github.com/trillium/infinitary-apps/blob/fm/task-infinitary-claude-fix/.pr-evidence/task-infinitary-claude-fix/prove-refused-clears.png?raw=true)

The reproduction tests fail on the code before the fix and pass after it.

![The four reproduction test files: 17 of 113 tests fail before the fix, all 113 pass after it](https://github.com/trillium/infinitary-apps/blob/fm/task-infinitary-claude-fix/.pr-evidence/task-infinitary-claude-fix/repro-tests-before-after.png?raw=true)

## Not proven

- Whether Anthropic gates a request on the shape Infinitary sends is not proven; the fix does not depend on it.
- The opt-in live canary was not run: it uses a real login.
- The setup token's hand-over to a real client is checked by scripted-query assertions, not a live client.
