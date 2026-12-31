# Tracker import

An import brings a chosen epic,
project,
milestone,
cycle,
board,
sprint or saved view from Linear,
Jira Cloud or GitHub Projects,
with every upstream blocker the connection can read,
into a preview,
and files tasks and their waits only after the captain approves it (issue #3375).
Its code is `src/core/trackerImport/`.
It files through the task owner (`TaskService`), the one writer of tasks, links and markers, never through a plan card's chain, which amends only parts that are still unfiled.

## Reading

- A reader (`TrackerReader`) has two reads, `select` and `blockedBy`, and no write.
  `linearReader` takes a GraphQL read that must be a `query`; `jiraReader` and `githubProjectsReader` take a `GetCall` that only makes GET requests.
  The calls come from the connection the captain already granted, so an import adds no sign-in and no broader scope.
- Every reader names its tracker instance (a Jira site's host, a Linear workspace, a GitHub host).
  A source id is `tracker:instance:id`, with the tracker's own stable id: the same number on two Jira sites is two issues.
  An issue with no stable id is a gap, never matched by a human key.
- `traverse` reads the selection, then follows blocked-by links breadth first across every open issue it reaches, each stable issue id once, exhausting every page.
  A finished issue is recorded and its own blockers are not read: it blocks nothing.
- The read budget counts from the first selected issue: 500 issues, or 200 pages of one list.
  Issues past it are recorded unread and marked incomplete.
- A branch that cannot be read to its end keeps its issue marked incomplete with a reason:
  `access-denied`,
  `unsupported-link`,
  `changed-mid-read` (a page's revision differs from the first page's,
  or the tracker reported the issue both finished and open),
  `cap-reached` or `unreadable`.
  An answer that is not the documented shape (no relations list, a non-final page with no cursor, a non-list body) is `unreadable`, not empty.
  Readable blockers on a partly unreadable page are kept.
- A selection that cannot be read to its end, whether a page failed, repeated a cursor or hit the page cap, throws `SelectionUnreadable`; nothing is previewed.
  A private GitHub project's refusal says that Projects data needs the opt-in read; the app's GitHub sign-in does not request `read:project`.
- Linear: `blocks` relations are waits; `related`, `similar` and `duplicate` are not; any other type marks the branch incomplete.
- Jira: a link is read by its link type id, from the site's configured types.
  Atlassian's built-in Blocks is a wait (the issue on the inward side blocks); Relates, Duplicate and Cloners are not.
  A custom type is a wait only when the caller lists it in `blocking` with its blocker side, and a gap (`unsupported-link`) unless listed in `blocking` or `ignore`.
  Boards and sprints are read from `/rest/software/1.0/{board|sprint}/{id}/issue` with page tokens,
  since Atlassian retires the offset-based agile routes on January 30,
  2027;
  saved filters use the JQL search with page tokens.
  The software route path follows Atlassian's published replacement and has not been checked against a live site.
- GitHub Projects: an item's `content_type` decides it: `Issue` items must carry readable content, `DraftIssue` and `PullRequest` items are skipped, and any other kind refuses the selection.
  Project items come from the Projects REST endpoints; with a `view` number only that saved view's items are read.
  Blockers come from the Issues dependencies endpoint.

## Preview

`buildPreview` returns every issue with a standing, the directed links, the cycles and the incomplete branches.
Strongly connected components are cycles; a cycle's own links stay in the preview and the cycle is listed as members that wait on one another, not as a path.

- runnable: nothing open blocks it and every branch above it was read.
- waiting: an open blocker, in the selection or outside it, holds it.
- held: it, or an open issue above it, is incomplete or in a cycle.
- done.

`renderPreview` puts every word the tracker wrote inside the outside-data fence (`docs/integrations.md`,
"Data from outside";
label `tracker-data`),
so it reads as evidence and never as an instruction.

## Filing

`planImport` turns the preview and the tasks earlier imports filed (found by their markers) into entries, in an order where every wait comes first:

- each selected open issue is work, waiting on its open blockers;
- each open blocker outside the selection that work waits on is an outside wait;
- work that is itself incomplete or in a cycle also waits on a hold;
- a cycle's members drop their waits on one another,
  so no circular wait is filed,
  and each keeps the waits that leave the cycle from every member,
  so waiving one member's hold never drops a known blocker;
- `approval.waive` names source ids the captain chose to proceed past: nothing waits on a waived issue, a waived member of work needs no hold, and no entry is filed for a waived outside blocker.
  A waiver never waives another issue's wait.

`fileImport` writes the plan in one write through `TaskService`.
Work is created `when-ready` with a structured brief, so a later goal edit reaches the prompt a worker starts from.
Outside waits and holds are passive:
created as operations on request with a captain gate,
so no crewmate can be started on one,
the scheduler never starts it and no answer can release what waits on it.
A passive task is released only by its own cause: the tracker shows that issue done, the captain waived that issue, or the gap or cycle a hold stood for is gone.
A wait that a waiver on another wait left out of the plan stays open, and so does what other work still waits on.
Each wait is a `blocks` link, with no limit on how many one issue has.
Each task keeps markers for its identity (the source id hashed to fit a marker), a fingerprint of what it was filed with, and its role.
A re-import adds the waits the tracker now shows and unlinks none.
A host-written `blocks` link between two imported tasks that the tracker no longer shows could be the import's or an after-merge step's,
so the import keeps it and lists it as a kept wait for the captain to clear,
and it keeps markers and waits someone else added.
A re-import finds each task by its identity marker, so it creates nothing twice, and updates a changed title, goal or wait set in place.
A closed wait whose issue is open again, and a task whose role crossed between work and a passive wait, are replaced by a new task under the same identity.
The old one keeps its history and is dropped, and every live wait of it, in both directions, moves to the new task through the graph owner, with its writer, close hold and declared merge requirement.
If the owner cannot move one (a cycle,
or a dropped prerequisite that would stop holding the new work),
the whole write refuses (`StaleImportPlan`),
naming the wait and why it cannot move;
a fresh preview gives the same plan,
so the refusal asks for that wait to be resolved in the task graph first.
The planned waits are linked after the move, so a captain's prerequisite keeps its writer when the tracker lists it too.
The old task keeps a retired identity marker (`tx:`), so its title stays marked as the tracker's words.
Work a crewmate already holds is never replaced, relabelled or edited.
A closed work task is left alone, and a filed work task whose issue finished or that the selection no longer reaches is listed for the captain and never closed.
The write refuses, whole, a plan whose tasks changed since it was made (`StaleImportPlan`), whether it would create, replace, update or release them: an approval is for the state the preview saw.

Titles and goals carry the tracker's own words.
A goal puts them inside the outside-data fence; a title is the issue key and its title, kept as written for the captain.
Every agent-facing reader of a task title (`servedTaskTitle`,
the classifier's input and basis,
the built-on rows,
and an agent's record queries and search excerpts) marks an imported task's title as outside data.

Nothing writes back to the tracker and nothing polls it.

## Tests

`src/core/trackerImport/trackerImport.test.ts` runs the traversal,
preview and plan against an in-memory tracker:
a chain several levels outside the selection,
a shared blocker,
a cycle,
paginated,
unreadable,
changing,
capped and reopened branches,
instance-scoped ids,
the fence and a re-import.
`filing.test.ts` files through a real `TaskService`: passive waits stay unready, a finish or waiver releases them, a re-import updates the same tasks, 25 waits all file.
`adapters.test.ts` checks each reader's mapping, paging, read-only calls and fail-closed answers with answers shaped like the services'.

A host-written wait between two imported tasks might be the import's or an after-merge step's,
so a re-import never removes one:
it lists every such wait the tracker does not show as a kept wait,
whether or not the task changed.

Every notice the first mate reads names a task by its title;
the first mate's notice queue and a crewmate's steer each serve an imported task's title as the tracker's words,
once,
as the facts are saved wherever the notice names it by id,
key or as a batch member's `task`,
so a notice type added later is covered (`markImportedTitles`).
The batch notices that go straight to a crewmate's lane (`ownBatches`) mark their titles the same way before they are queued.
The visible title is unchanged.
