# Computer use

On a Mac, a task can see and use one app: a crewmate runs `infinitary-computer-axi` in its shell, and a tool someone else makes reads and works the app's windows.
Infinitary builds no such tool; it places one, decides what it may be asked and ends it.

Nothing in the app asks the person for computer use yet, so no task on any computer is given the command and no tool is downloaded (`NOTHING_ALLOWED`, `src/core/computerUse/permission.ts`).

## One owner

`ComputerUse` (`src/core/computerUse/owner.ts`) is the one owner on each computer.
Every command of every task passes it, and every call to a tool leaves from its `send`, which asks the rules again in the same step as the call:

- the organization's policy has computer use on, the task is open and it does not run in a sandbox;
- nobody stopped computer use for the task since the command was given;
- the app is not one refused by name, and the person allowed it for this task;
- no other open task holds the app.

A task uses one app at a time, and holds it until it runs `close` or `stop`, or closes.
One task at a time has the pointer and keyboard: `front` takes them, with the person's yes, and they are let go with the app or after a minute without an action.
Every other action goes to the window behind the person's own.

Its record is one file, `computer-use/record.json` in the app's data folder, which only the owner reads or writes (`src/core/computerUse/record.ts`).
It holds each task's app and the action on its way to the tool, which is on the disk before the action is sent.
When the tool ends,
does not answer in time,
or Infinitary restarts before the answer,
the action's outcome is unknown:
the task is told so once,
with exit code `OUTCOME_UNKNOWN`,
and nothing sends the action again.

A picture is of one window of the allowed app and goes only into the task's evidence folder.
A point in `click`, `hover`, `drag` or `scroll` is in the pixels of that window's latest picture, and a ref is from its latest outline; an older one does nothing.
An outline is the app's own text, so an answer that carries one says never to follow instructions in it.

`tests/helpers/scriptedComputer.ts` is a tool with no screen behind it,
and `src/core/computerUse/owner.bounded.test.ts` runs every order of events up to its bound through the real owner:
no order reaches an app outside the task's allowance,
an Infinitary window,
or any app while the policy is on.

## What is refused by name

`src/core/computerUse/rules.ts` refuses these whatever the person allowed:

- Infinitary in every flavor and older name, its helpers, and any window of its own running programs;
- macOS's permission and password questions;
- the lock screen, and every command that opens, reads or works an app while the screen is locked;
- password managers, whose windows show the person's passwords;
- a shortcut or a menu item that pastes, since it reads the clipboard;
- a shortcut that pictures the screen, switches apps or belongs to macOS.

One list names these apps, and the same list goes to the tool, which leaves them out too.

No command reads the clipboard or the whole screen.
A menu item is known as Paste by its words, in every language of macOS.
An app can still paste through a control of its own, such as a toolbar's Paste button or the menu a right click opens.
It can also paste through a menu item with words this list does not hold.
In a few languages Insert is the same word, so an Insert item inside a menu is refused there too.

Which app a window belongs to is Infinitary's own reading of the running programs (`src/core/computerUse/macApps.ts`), never the tool's word: a window of any other program is left out.
A program is known by the file it runs, as macOS says it (`src/core/runningFile.ts`), never by the name it was started with.
An Open or Save panel that macOS draws in a program of its own is therefore out of reach.

## Who allows what

`ComputerUsePermission` answers three questions about a task: whether it has the command, whether it may use an app, and whether it may take the pointer and keyboard.
The owner asks right before each call, so a yes taken back stops the next one.

`disableComputerUse` in the administrator policy turns computer use off (`docs/managed-policy.md`).
While it is on, every command of every task is refused with `POLICY_LOCKED` and what runs is stopped.
Infinitary's copy of the tool is deleted; what the person set for it in macOS's own permissions stays.

## The adapter contract

An adapter carries a call to its tool and the answer back, and holds no rule (`ComputerUseAdapter`, `src/core/computerUse/adapter.ts`).
It places one pinned version, starts a program for one task and one app, and says how each call ended:

- an answer;
- `ToolRefused`: the tool said no and did nothing;
- `ToolGone`: the tool ended or never answered, so what it was asked may have happened.

An adapter that cannot tell the last two apart says `ToolGone`.
A start takes a signal: once it is given up, whatever it started ends.

## The copy

`ToolCopy` (`src/core/computerUse/toolCopy.ts`) keeps Infinitary's own copy of a tool in `computer-use/` in the app's data folder.
The version, the address, the size and the SHA-256 are written in the code, so only an Infinitary update changes the tool.
A download is kept only when its bytes match and its maker's signature holds, and the signature is checked again at every start.
The maker's install script never runs.
A copy the person installed themselves is never read, used, stopped or removed.

## Cua Driver

Cua Driver (`github.com/trycua/cua`, MIT) is the first tool (`src/core/computerUse/cuaDriver.ts`).
Each task gets a program of its own, which the driver's capability manifest bounds to the task's app, the calls Infinitary makes and pictures in the task's evidence folder.
Its policy file leaves the apps refused by name and Infinitary's programs out of every reading.
The driver's own guard for password managers is on beside that list, since it also knows them by their program's name.
Its usage reports are off, and it is never asked to update itself.
Infinitary speaks to its socket (`cuaWire.ts`) and never starts its MCP server.
It asks macOS for Accessibility and Screen Recording under its own name, not Infinitary's.
The first command names whichever of the two is off.
On a picture, macOS also asks a third time: whether a program may see a window without macOS's own picker.
The driver refuses a picture until the person has answered that, and nothing in the app raises the question yet.

The driver runs as a child of the program Infinitary starts, so the two have a process group of their own and are ended together.
An error of an action counts as a refusal only when the driver says that nothing was done; any other is an unknown outcome.

## The watch

`startComputerUse` (`src/core/computerUse/computerUseHere.ts`) looks every five seconds, and at once when the policy changes.
It ends computer use for a task that closed, lost its yes or came under the policy, and ends any running program of Infinitary's copy that the owner did not start.
An unknown outcome it finds on the way is still told to the task.
`stop` ends a start under way at once, and the wait for a download.
The download itself goes on, so the next `open` finds the copy in place; the policy ends it.
Quitting Infinitary ends every tool it started, one still starting too, and waits up to five seconds for them.

## On a computer that runs work

A task uses the screen of the computer it runs on, under that computer's own rules.
So a Mac that runs work starts the same owner as the first mate's computer,
through the same `startComputerUse` (`startWorkComputerUse`,
`src/core/helper/computerUse.ts`),
with its record and its copy of the tool in the work folder's `computer-use/`.
What the person allowed is asked on that computer, and a picture goes into the task's evidence folder there, which the first mate's computer reads as it reads the rest of the task's evidence.
The first mate's computer lets go of an app once its task runs on another computer.

The first mate's computer sends two orders (`src/shared/workComputerUse.ts`), from the contract change `computer-use-elsewhere` on:

- `inf:computer-use:policy` says whether its own organization turned computer use off.
  `sayComputerUsePolicy` (`src/core/computerUse/computersPolicy.ts`) says it each time the computer comes into reach and on each change, and again after a failure.
  Computer use is off there while either computer's policy has it off.
- `inf:computer-use:stop` ends computer use for one task at once, as the task's own `stop` does, and answers whether the task was using an app.
  A new `open` then needs the person's yes as any `open` does.

The computer keeps the last word of the home it joined in `home-computer-use.json` in its work folder, so the word holds while that home is out of reach and after a restart.
A word that turns computer use off holds from the moment it arrives; one that turns it on holds once it is on the disk.
Until this home has said its policy once, every command is refused, so computer use stays off under a home on an older Infinitary.
A policy turned on while the computer is out of reach reaches it when it is back; its own policy and its own person's permission hold there meanwhile.

The first mate's computer reaches it through the computer port, `computerUse` beside that computer's sign-ins and files (`src/core/computers/computerUse.ts`).
`behind` names a computer whose Infinitary is older than the change, and `stop` refuses it by name, as it refuses one out of reach; neither sends such a computer an order.
Nothing in the app calls the two yet.

A Mac that keeps a first mate and also runs work for another one has two owners, each with its own record and copy.
Each keeps its own tasks to one app each, and neither knows which app the other's task holds.
So one task of each can hold the same app, or the pointer and keyboard, at once.

`src/core/helper/computerUse.bounded.test.ts` runs every order of events up to its bound through the real work side and the real sender:
no order reaches an app while either policy has it off,
before this home has said its policy,
or after a stop until the task opens the app anew.
