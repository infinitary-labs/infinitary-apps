# A heavy run says its work happens elsewhere

Issue #1905: the line reads only a run's own programs, so a run busy in a container, a simulator or Xcode's build service was reported to its crewmate as using almost no processor.
Each report cost a turn, and one led a crewmate to cancel a working run.
The maintainers welcomed an option by which a run says so itself.

What a crewmate is now told:

- `CREWMATE_LOAD_LINE` and its Windows form (`src/core/pi/piResources.ts`) name `--work-elsewhere`, when to add it and that a stuck run then brings no notice.
- `ANTIGRAVITY_LOAD_LINE` keeps the words it had, byte for byte.
- A crewmate on a computer whose app predates the option (`noWorkElsewhere`, the `heavy-run-work-elsewhere` contract change) reads the line without that sentence, since the load command there refuses the option.
- The load command's own help says the same, that such a run is never told it uses almost no processor, and that the outermost of nested runs is the one to give it.

This adds about 60 tokens by the app's characters-per-four estimate on every load-enabled crewmate but an Antigravity one; the first mate's fixed prompt is unchanged.
The `heavy-run-quiet` wake keeps its words, and a run without the option is told as before.

## Served sentence ledger

- Added: Add `--work-elsewhere` before `--` only when its work happens outside its own programs, such as in a container, a simulator or Xcode's build service, which the line cannot see: no notice then comes if the run gets stuck, so check on it yourself.

No served sentence is removed or altered.
