# Trim the crewmate's fixed context back under its budget

A prompt-budget run on main found a crewmate reading of 31,056 tokens (Claude, reviewed) over its 30,720 budget, which the `generate_image` tool added in its last change had pushed over.
This revision shortens served crewmate wording without changing what any of it asks, and moves two lists of names (`reads` and `sql`) to the refusals that already carry them.
The first mate's fixed context and contract are unchanged.

## Served sentence ledger

Each item is in `node scripts/served-sentences.ts`'s order; the command-help lines (items 32 to 43) repeat the tool lines they bridge and carry the same marks.

1. Before: If a batch leaves out a change, it says why: repair it and show a new merge card.
   After: If a batch leaves out or sends back a change, its words say why and how to show the repair: follow them, repairing and showing a new merge card.
   Mark: kept: one sentence now covers both batch cases; the answer states the reasons and the repair it asks for.
2. Before: If a batch sends back a change, its words say why, how often it went back before, which of the batch's checks never ran on it and how to show the repair: follow them.
   After: If a batch leaves out or sends back a change, its words say why and how to show the repair: follow them, repairing and showing a new merge card.
   Mark: kept: the batch's own words give the reasons, the earlier sends and the unrun checks, so the crewmate still follows them; item 1 holds the sentence.
3. Before: A week after your task closes, the app removes this folder and anything else you left beside it, except your card body folder, unless open or active work still builds on it, carries its work on or retries it on a stronger model, directly or through earlier tasks.
   After: A week after your task closes, the app removes this folder and anything else you left beside it, except your card body folder, unless open or active work still builds on it, carries its work on or retries it on a stronger model, directly or through earlier tasks, which stay protected even before the later one starts.
   Mark: kept: the same protection, said once for the chain.
4. Before: Every earlier task in that chain stays protected, even while the later task has not started.
   After: no served sentence resembles it
   Mark: kept: the same sentence, shortened by the end of the wait.
5. Before: Search only folders you can name - your working copy, a project's folder from tasks with projects true, a task's evidence folder from its by-key read - never the whole disk or your home folder: macOS then asks the captain about other apps' data, and your command waits until they answer.
   After: Search only folders you can name - your working copy, a project's folder from tasks with projects true, a task's evidence folder from its by-key read - never the whole disk or your home folder: macOS then asks the captain about other apps' data, and your command waits.
   Mark: dropped: "until they answer"; the command still waits.
6. Before: It stays while you are working, idle, paused, or waiting for review or a merge.
   After: no served sentence resembles it
   Mark: kept: moved to the next sentence, "It stays while you work, idle, pause or wait for review or a merge, and goes when the task is done or dropped...".
7. Before: The app removes it when the task is done or dropped, after its writers stop, with no seven-day wait.
   After: It stays while you work, idle, pause or wait for review or a merge, and goes when the task is done or dropped, after its writers stop, with no seven-day wait.
   Mark: kept: merged into the sentence quoted in item 6.
8. Before: A cancellation or a failure that closes the task can remove it without a last chance to copy files out; a failure that can resume does not.
   After: A cancellation or a failure that closes the task can remove it with no last chance to copy files out; a failure that can resume does not.
   Mark: kept: same rule, reworded.
9. Before: A run that never asked remains visible, not contained.
   After: no served sentence resembles it
   Mark: dropped: "A run that never asked remains visible, not contained." The served text no longer says an unreserved run is only visible; it says nothing a crewmate acts on.
10. Before: When a run's program ends, its wrapper's last line on standard error names the peak memory the line measured beside your declaration; a later declaration of the same work may use it.
   After: When a run ends, its wrapper's last line on standard error names the peak memory measured beside your declaration; a later declaration of the same work may use it.
   Mark: kept: same rule, shortened.
11. Before: inf.subscribe(read, args, onValue, onError?) answers only a read listed here, one of computers.resources, quota.snapshot, tasks.board, tasks.detail, tasks.search, feed.recent, forge.changes, automation.list, automation.kept, batches.list, knowledge.collections, knowledge.graph, knowledge.concepts, knowledge.directions, knowledge.findings, knowledge.entry, knowledge.direction, settings.current.
   After: no served sentence resembles it
   Mark: moved: the refusal names the reads — `reads names "<read>", which is not a read a card may use: name only <every read>, and emit it again.`
12. Before: Optional: views of the app's record this card's script may query, from v_version_v1, v_tasks_v1, v_task_events_v1, v_usage_v1, v_feed_v1, v_quota_windows_v1, v_routing_v1, v_placements_v1, v_projects_v1, v_repos_v1, through inf.subscribe("sql", { sql, params }, onValue).
   After: Optional: views of the app's record this card's script may query, each one this version publishes (emit_card refuses another and lists them), through inf.subscribe("sql", { sql, params }, onValue).
   Mark: moved: the refusal names the views — `sql names "<view>", which is not a view this version publishes: name only <every view>, and emit it again.`
13. Before: The app draws a careful review tick on each change part's row, one part included, ticked for a part with a review; an answer part takes no review and no merged need on it; the body asks no careful question.
   After: no served sentence resembles it
   Mark: moved: the card contract (`CARD_AUTHORING`) says it once — "On a plan card that declares parts, one included, the app draws a careful review tick on each change part's row, never an answer part's ... and the body asks no careful question"; the parts text keeps "An answer part takes no review and no merged need on it."
14. Before: The captain's own click on it is recorded and served as already allowed to later turns of this task, its reviewer, a stronger-model retry and a takeover of its work, so none asks again.
   After: The captain's click on it is recorded as already allowed for later turns of this task, its reviewer, a stronger-model retry and a takeover, so none asks again.
   Mark: kept: same grant, shorter words.
15. Before: covers is the standing direction in the captain's voice, naming the kind of write and where, such as: Post replies to reporters on this project's issues.
   After: covers is the standing direction in the captain's voice, naming the kind of write and where.
   Mark: dropped: the example "Post replies to reporters on this project's issues"; the rule is unchanged.
16. Before: Optional: a short label (at most 32 characters), such as Try it or View booking, for a button the app adds under this card's body that opens this task's browser for the captain to watch.
   After: Optional: a short label (at most 32 characters), for a button the app adds under this card's body that opens this task's browser for the captain to watch.
   Mark: dropped: the example label words "such as Try it or View booking"; the length limit stays.
17. Before: It only opens the view: it never answers or closes the card.
   After: It never answers or closes the card.
   Mark: kept: "It never answers or closes the card." says what it did.
18. Before: Optional, only beside browser_button: an .html or .htm file of your task's project, such as index.html, that the button opens, with the captain in control, by its working-copy-relative path, with no .. and no link on the way.
   After: Optional, only beside browser_button: an .html or .htm file of your task's project, such as index.html, that the button opens, by its working-copy-relative path, with no .. and no link on the way.
   Mark: dropped: "with the captain in control"; the page rule is unchanged.
19. Before: The app serves only files inside the project folder; the click opens the current file or says it is not there yet.
   After: The app serves only project files; the click opens the current file or says it is not there yet.
   Mark: kept: same rule, shorter words.
20. Before: The app pauses your browser before the card goes up; its commands refuse until the captain returns control, and only their Return control resumes you, once, with your earlier refs gone.
   After: The app pauses your browser until the captain returns control, which resumes you once, with your earlier refs gone.
   Mark: kept: the pause until the captain returns control, one resume and the lost refs all stay; the refusal of commands during the pause is dropped from the words, since the pause itself is said.
21. Before: It is never a card or a feed line; the captain reads it on the task's record.
   After: It is never a card or a feed line.
   Mark: dropped: "the captain reads it on the task's record"; the note is never a card or feed line.
22. Before: On a pushed branch that joins a batch it covers that branch only: the batch pull request runs the project's pull request checks.
   After: no served sentence resembles it
   Mark: moved: Delivery judgment says "a pushed branch's declaration covers that branch only, since its batch pull request runs the project's pull request checks".
23. Before: Only the prompt and the reference pictures you name leave your conversation, to OpenAI.
   After: Only the prompt and the references you name leave your conversation, to OpenAI.
   Mark: kept: still names what leaves the conversation, to OpenAI.
24. Before: The answer gives the path, size and transparency, and shows the picture: look at it before you use it, and for a change call again with it as a reference and a new path.
   After: Look at the picture the answer shows before you use it; for a change, call again with it as a reference and a new path.
   Mark: kept: the answer itself gives the path, size and transparency and shows the picture; the look-at-it and call-again rules stay.
25. Before: What the picture shows and how it looks, in full: subject, style, colors, framing and any text in it.
   After: What the picture shows, in full: subject, style, colors, framing and any text.
   Mark: kept: same rule, shorter words.
26. Before: Where to save it: a new .png path in your working copy or task folder, relative to your working copy or absolute.
   After: A new .png path in your working copy or task folder; an existing file is never replaced.
   Mark: kept: the path rule and the never-replaced rule stay in one sentence.
27. Before: An existing file is never replaced.
   After: A new .png path in your working copy or task folder; an existing file is never replaced.
   Mark: kept: stays in the sentence quoted in item 26.
28. Before: Up to 5 pictures (PNG, JPEG or WebP) in your working copy or task folder that the picture follows, such as an earlier frame.
   After: Up to 5 PNG, JPEG or WebP pictures in your working copy or task folder for it to follow, such as an earlier frame.
   Mark: kept: same limit and formats.
29. Before: Width x height in pixels to ask for; the model may make another size, which the answer gives.
   After: Width x height in pixels to ask for; the model may make another.
   Mark: kept: same ask; the answer gives the size it got.
30. Before: auto lets the model pick.
   After: auto lets it pick.
   Mark: kept: same.
31. Before: transparent for a sprite or icon on no background; auto lets the model pick.
   After: transparent for a sprite or icon; auto lets the model pick.
   Mark: kept: same.
32. to 43. The command help repeats items 11 to 22 under `infinitary-card-axi emit`, `infinitary-task-axi progress` and `infinitary-change-axi check`; each carries the mark of the item it repeats.

First mate: 0 removed or altered sentences.
