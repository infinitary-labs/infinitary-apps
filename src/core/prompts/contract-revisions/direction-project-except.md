# A direction for a whole project, with chosen repositories left out

Outside issue #1480, which a maintainer marked pr-welcome: someone grouped several repositories into one project and asked for a delivery rule covering all of them but one; saving it for the project, by its task key or its id, was refused, and saving it for one repository could not leave another out.

What the first mate is now told:

- The `direction` line of `app_change` says a direction's scope may be a project by its task key or id, or any of its repositories' ids, and reaches the crewmates of every repository in it.
- The same line says `except` on add or revise leaves some of that project's repositories out, by id or name, so their crewmates never read it; a revise without `except` keeps the list while the project stays, a revise onto a left-out repository takes that one off the list even without `except`, and `except: null` clears it.
- Served directions carry `"except": "<repository names>"` on a direction that leaves repositories out, so the first mate sees where it does not apply; the crewmates of a left-out repository are not served it at all.

- A direction change refuses leaving out the repository the direction is saved for, naming the project's task key as what passes; a revise onto a left-out repository takes it off the list, which the `direction` line says.
- A `correction_case` offer accepts a whole project's id or task key as its reach, and a replacement that names none keeps its direction's reach, a whole project's included; its refusal now names a repository's id or a project's id or task key as what passes. `guide` steers declared running work in every repository the saved direction reaches and none it leaves out.

Homes: the scope and `except` rules are the `direction` line; what a direction leaves out is the served direction's own field.
The first mate's fixed context is unchanged: action lines are served in `app_state`'s answer, where the `direction` line grows by about fifty tokens; a served direction grows only when it leaves repositories out.

The marked list from `node scripts/served-sentences.ts`: it lists no removed or altered sentence for the first mate or a crewmate. Marked by hand from the line itself:

1. First mate, action `direction` · "add takes text and scope: everywhere (…), captain (…) or a project id (you and that project's crewmates)." Kept: the sentence is unchanged up to its last choice, which widens to "a project by its task key or id, or any of its repositories' ids (you and the crewmates of every repository in it)", and gains the `except` clause, whose parenthesis says a revise onto a left-out repository takes that one off the list even without `except`, as a direction change does; nothing it said is dropped.
