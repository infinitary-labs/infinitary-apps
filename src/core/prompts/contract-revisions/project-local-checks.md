# A project's local checks

Outside issue 1822 asked for an ordered list of project checks a crewmate runs before it offers a change.
Its maintainer welcomed a first part: a project lists its commands in order in its settings file, the app runs them at the exact commit the crewmate offers and records each command, its result and that commit, a failure goes back as failed with nothing retried, and the results show with the change's other evidence.
This revision serves that part.

## What a crewmate now reads

- A new tool, `run_local_checks` (`infinitary-change-axi local-checks`), served only to a crewmate making a change whose project's applied settings file lists `localChecks`, whose working copy is on the home, and whose commands run in no container, virtual machine or cloud sandbox.
  Its description says what it runs, that uncommitted changes are refused, that it answers at once and the result comes as a background job's end while the crewmate's other commands go on, that the run stops at the first failure with its last output, that the app records each result with the commit for the merge card, and that nothing retries.
  Its answer says the run started, or why nothing started: no list, uncommitted changes, or a run of the task's still going.
  The run's end is a `job-exit` wake with the same words a job's end has, its output the run's result.
  It takes no parameters.
- One sentence in the builder's brief, in the same case only: the project lists local checks, so commit and run them before pushing or offering a version; the merge card shows the newest run at the version it offers.
  The verb is `namedInPrompt`, so it has no call template among the command lines; that sentence names its command.

Homes: the tool's own description, and the builder's brief for when to call it.
A crewmate in a project with no list is served neither, so its fixed context does not grow.
The first mate's prompt and its own tools are unchanged, and no served sentence is removed or altered.
