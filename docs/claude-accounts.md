# Claude accounts

Settings → Intelligence lists the Claude accounts a person can run on, one distinct row for each, and the person chooses which one a turn uses.
The setup token itself is described in `docs/claude-client.md` ("A Claude setup token"); this page is the part a person sees and the rules that keep it honest.

## The rows

One row for each setup token the person added, and one for the sign-in this computer's Claude Code already holds.
Rows are never merged.
A row shows its name, the plan the person said it is on (a token says nothing of its plan, so it is never guessed), its source (setup token, file, program or sign-in), the expiry the person gave, and its status: In use, Pinned, Refused, Not measured, or that the token cannot be read now.
An account the app does not measure says Not measured, never a made-up allowance.

## Adding a token

Add a setup token takes a name and one of three sources: a pasted token, a file the token is read from, or a program that prints it.
Test and save asks Claude once, with a cheap model and no saved session (`src/core/claude/claudeAccountProbe.ts`), and saves nothing unless Claude answers.
A refusal names the typed reason Claude gave; a token Claude does not take, and a Claude that could not be reached, are their own answers.
Replace token runs the same test on a new token under the same name.

A pasted token is kept in the app's protected secrets as a hidden entry (`docs/secrets.md`, "App sign-ins"); the saved file `claude-accounts.json` names it by reference and never holds a token.
The token is never written to the run's settings file, a log or the window: a view carries none, and a save carries a pasted one once, in.
A computer that keeps no Secrets cannot save a pasted token; a file or a program still works.
Each read of a pasted token is a use in Secrets' history, so the core keeps the value in memory for five minutes, a file or program's for thirty seconds.

## Choosing: pinned is the default

The pinned account is the only one a turn runs on.
Use this pins another, including the sign-in this computer holds.
When Claude refuses the pinned account, the app stops and says so; it never switches to another account on its own.
A pinned token that cannot be read makes the Claude account signed out (`setupTokenPinned`, `ClaudeAuthBackend.health`), never the sign-in another login holds.

Spread across accounts by allowance left is an opt-in checkbox.
It picks among the readable accounts Claude has not refused, over `pickPoolToken`; the app measures no allowance for a token, so the order is the list's order.
Switching accounts restarts the prompt cache, and the section says so.

## A refusal

Claude's refusal is held on the token that earned it (`refused.digest`).
A replaced or re-entered token has another digest, so the mark ends and the account's refusal is cleared the same moment (`tryAgain`); Try again ends it on the person's word, and Test marks a refusal it sees.
Claude's own record clears only a mark it set (`markedByStanding`), never one Test found.
The banner (`src/core/orchestrator/flagship.ts`), the feed line (`src/shared/plainProblem.ts`) and the account row (`accountRows.ts`) say the typed reason in words (`refusalKind`, `src/shared/authFailure.ts`): the organisation is not allowed, billing needs attention, or the allowance is spent.
They keep the code beside it for support, offer to choose another account, and never say "Extra usage off" for an account Claude refused.

## A run's settings file

A run whose settings file names `claudeSetupTokenCommand` or `claudeTokenPool` keeps its route (`docs/run.md`, "A settings file"): Settings lists those tokens read-only (`runSettingsRows`) and changes none.
A run with no settings file reads the chosen account in the app's window.
A computer a task is placed on gets no token.

## Where it lives

- `src/shared/claudeAccounts.ts`: the rows, the save and the change that cross the window.
- `src/core/claude/claudeAccounts.ts`: the saved file, the token slot (`registerAppSetupTokens`) and the broker.
- `src/renderer/src/settings/ClaudeAccountsSection.tsx`: the section; every control is a button or field in the tab order, and focus returns to Add a setup token after a form closes.
- Tests: `claudeAccounts.test.ts`, `claudeAccountProbe.test.ts`, `claudeSetupToken.test.ts`, `claudeAuth.test.ts`, `claudeTokenPool.test.ts` and `ClaudeAccountsSection.test.ts`.
