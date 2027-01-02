# Skills the person names

Issue 1387:
a crewmate runs one of the person's skills when they name it in their own typed words,
including a skill whose front matter keeps it from the model unasked (`disable-model-invocation: true`).
The owner is `src/core/session/namedSkills.ts`; where the text rides is `src/core/orchestrator/servedSkills.ts`.

## How a name is written

- `/name` as a message's first word names one skill; the words after it are its arguments.
- `$name` names a skill anywhere, as many times as the person likes: `$deploy $release-notes`.
- A name is lowercase letters, digits and hyphens, starting with a letter, so `$5` and `$HOME` name nothing.
- Code never counts: fenced blocks and inline code spans are read past.
- `/feedback` stays the app's own command (`src/shared/feedback.ts`).

Only words the person typed in an Infinitary window count:
a message box's own words,
never words spoken on a call,
words sent through the person's own command (`infinitary-axi`,
which a script or an agent of theirs may run),
a message taken back,
a pasted text or a file that rode the message.

## Where the words come from

- **A task's Crewmate tab, and a reply under its crewmate's card.**
  A line that names skills carries each skill's text in the turn that serves the line, whether the lane serves it or a native steer takes it into a running turn.
  A conversation that replaces the open one is served them again on its restart row,
  read from the task's Crewmate tab lines and card replies on its record:
  each served name once,
  with the arguments of its latest naming,
  under words saying the captain named them earlier and not to redo what the record shows done.
  A name that matched nothing was reported on its own line and is not repeated there.
  A reply a call's voice gives names none.
  Words typed in the reply field but sent with a decision card's choice go out with that choice, not as a reply, so they name none either;
  a note's own button, such as Done, and an ended card's Close send them as a reply, which names skills.
- **The message that starts or files a task.**
  The first mate's turn on a message naming skills carries a note asking it to keep each name in `user_words` as typed (`SKILL_NAMES_NOTE`, `wakes.ts`).
  When it starts or plans the task,
  the host keeps on the intent each name that `user_words` holds and the person's typed words of that turn hold too (`typedSkills.ts`);
  the first mate's own words can never name a skill on their own.
  Every task that finds an answer, such as a planning, research or reproduction task, is told to plan for the skills rather than run them.
  Every part filed from the approved plan carries every skill the plan's ask kept, marked `skillsFrom: "plan"` (`planChain.ts`),
  and its brief says they were named for the whole plan and that it follows only those its own goal calls for.
  Those skills ride the task's brief, which a restarted conversation reads again, and a retry of the task on a stronger model keeps them.
  A review started from the task's merge card reads the task's intent without them, since nobody named them for the review.

## What a crewmate receives

A name matches only a skill the crewmate's session is already served:
the working copy's skills (`projectResources.ts`),
then the person's own under Global instructions and skills (`docs/personal-resources.md`),
a project name winning.
A working copy's skill answers to its folder's name or to the `name` its front matter gives,
and a `SKILL.md` nested at any depth under a skills folder answers too, as Pi finds one,
by its front matter's name or else its folder's.
Front matter is parsed as a session parses it (`skillFront`, `skillLine.ts`),
so `disable-model-invocation: true # only when asked` still keeps a skill for the user alone,
and a block that does not parse is read line by line for that key.
An administrator's `disableRepositorySkills` and `disablePersonalResources` keys still decide which exist.
Plugin skills are not matched by name.

Each served skill arrives whole in a `<named_skill>` tag naming its folder, front matter included.
Its `SKILL.md` is read off the main thread before the turn is composed:
a brief's when the brief is written,
a Crewmate tab line's or card reply's when it is sent,
and every skill those lines named, those still waiting on its lane included, when its conversation opens (`servedSkills.ts`).
`$ARGUMENTS` becomes the words after `/name` as typed,
code included;
`$ARGUMENTS[N]` and `$N` become the Nth of those words counting from 0,
a quoted span counting as one;
and `${CLAUDE_SKILL_DIR}` becomes the skill's folder.
Arguments a skill names no place for follow its text as `ARGUMENTS: ...`, as Claude Code does.
The app runs none of a skill's `!command` lines; the crewmate runs what fits its task with its own shell.
The words before the skills tell the crewmate not to call a Skill tool for them, so Claude follows a user-only skill without the refused call.

A name that matches nothing arrives as a line saying it is not served and why:
no skill of that name is served,
its `SKILL.md` is unreadable or larger than 128 KB,
or the task runs on another computer,
whose files the home cannot read.
The crewmate tells the person in its report.

Antigravity lists the skills it is served in its instructions, and leaves out every user-only skill there (`docs/antigravity-client.md`, "Instructions"), as Claude and Pi leave them out of theirs.

## Checks

`namedSkills.test.ts` holds how names are read and what a crewmate receives;
`typedSkills.test.ts` holds which names a started task keeps;
`namedSkills.crew.test.ts` drives a Crewmate tab line, a card reply,
a task's first prompt and a restarted conversation through the crew harness;
`antigravitySession.integration.test.ts` holds the Antigravity list;
and the journey `tests/e2e/named-skills.spec.ts` reads the stand-in model's requests on a Pi crewmate.
