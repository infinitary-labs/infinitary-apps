# Words a crewmate was told twice or could not use

The crewmate's fixed context was 19 tokens over its budget on the largest case (Claude, direct-pr, Careful) after the mechanical-step sentences joined it.
The first mate is served the same words as before.

Later words for resting tasks' caches put the case 69 tokens over, so three more repeats leave too.
The largest reading falls from 33,861 to 33,779 tokens of 33,792.

Served sentences removed or altered:

1. `capture_panel`, "It photographs your version drawn out of sight until place_panel puts it on the captain's rail, then the panel docked."
   Mark: moved: the sentence was said again in the homes a panel task reads.
   The personal-panel skill's "Before you report", which the task opens first, says "While you work it photographs your draft, drawn out of sight; the captain's rail keeps the version he had." and "Then `capture_panel` again photographs it docked, as he sees it."
   The capture's own answer says it each time: "This is your version of the panel, drawn out of sight: the captain's rail does not show it yet. place_panel puts it there; capture again then to see it docked."
2. `emit_card`, `required_actions`, "The first mate may declare immediately required actions on a non-merge card."
   Mark: dropped for a crewmate: it says what another seat may do.
   The first mate is still served it, and a crewmate's own rule stays: "a crewmate's step with now: true on a card without a merge goes up on its own card at once instead".
3. `emit_card`, `parts`, "The first mate's one start_plan files them all."
   Mark: kept: the same description already says "Only on an answer task's plan card: the tasks its approval files".
4. `check_change`, `diagnosis`, "Read the failed step and logs."
   Mark: kept: `read_workflow` says "Read failed logs before diagnosing check_change".
5. `place_panel`, "Run it before every report, then capture_panel to photograph the panel docked; ..."
   Mark: shortened: "Run it before every report" stays, and the skill section the sentence names says "Then `capture_panel` again photographs it docked, as he sees it."

`src/core/prompts/contract-revisions/trim-first-mate-unusable-fields.md` is the same rule in the other direction: a seat is not served words it can never use.
