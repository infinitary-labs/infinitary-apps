# Rows moved from kunchenguid/firstmate stay on the backlog

The captain's go-ahead on a real-app move: after "Bring these over", 61 imported tasks started at once and overloaded the computer, though the card said none starts until the captain says so. `start_plan` files each kept row as `when-ready`, the ready sweep woke the first mate, and the first mate gave each row its go.
The Moving from kunchenguid/firstmate runbook's first-mate guide (`resources/runbooks/from-firstmate/guide.md`) now says, with no change to the core prompt or a tool:

- After the approval, set every row it filed to `start_policy` `on-request` with `update_task`.
- Never give a row that came from kunchenguid/firstmate its go with `start_now`, never restart one, and answer a `ready-start` wake for one with "waits for the captain" until the captain starts it by hand.

The crewmate's skill words its card the same way: every row comes over on the backlog and none starts until the captain starts it by hand.
The guide grows by about 45 tokens in the first mate's served runbook instructions while the runbook is on.
