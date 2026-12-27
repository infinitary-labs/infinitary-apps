# The glance

On a Mac and on Windows, two counts at the top centre of each screen say what waits on a person without switching windows: how many crew are working, and how many cards wait on them.
It is this computer's own, off until a person turns it on in Settings → General, beside Notifications, and it keeps nothing on screen when there is nothing to say.
Linux and the phone apps are unchanged: the phone's widget already shows the same two facts (`docs/phone-push.md`, "What the widget is told").

| Part | Where |
| --- | --- |
| The switch and its file | `src/shared/glance.ts`, `glanceFile` and `GlanceHost` in `src/main/notch/host.ts` |
| Where it sits on each display | `src/main/notch/placement.ts` (`placeGlance`, `macMenuBarHidden`) |
| Which state shows, and the pops one display owes | `src/main/notch/state.ts` (`glanceShows`, `PopQueue`) |
| The windows, the facts they react to and the clicks | `src/main/notch/glance.ts` (`NotchGlance`); the Mac strip window list: `src/main/macMenuBarShield.ts` |
| The page: one black shape, the counts, the list, the pop | `src/main/notch/page.ts` (`glancePage`, `readSignal`) |
| The words a display draws | `src/main/notch/view.ts` (`glanceView`) |
| The camera guides on a notched Mac display | `src/main/notch/guides.ts` (`cameraOn`) |
| The facts it reads | `glanceOf` in `src/core/phoneGlance.ts` |
| The row in Settings → General | `GlanceRow` in `src/renderer/src/settings/GeneralTab.tsx` |

## What shows at rest

Two counts,
shown whenever either is above zero:
crew working (`glanceOf`'s `working`,
the tasks with an ember mark now) and cards waiting on you (its `open`,
the open stack without minimized or ended cards).
They read the same record the phone's widget is told, so a window that views another computer's first mate shows that first mate's counts the same way.
A right-to-left language swaps the two counts once: the counts' row keeps its left to right order, and the script puts the working count on the right.
The counts never move or hide while the shape is out.

## One shape

Rest, open and pop are one black shape that grows and shrinks, and the list and the pop grow downward under the counts.

- **Open on hover.**
  After the pointer rests on it for 0.3 seconds, or while the card overlay is up, it lists up to 4 waiting cards (what each asks, and its project) and up to 3 working tasks.
  It closes when the pointer leaves.
- **A pop for each new card.**
  It fires on the moments the app already notifies about,
  with the same words,
  and takes the place of the system notification on that computer:
  one line under the counts,
  about 288 points wide:
  the first mate's name first when a person keeps several (the notification's subtitle),
  then what the card asks,
  its name and how many more wait,
  the name cut with an ellipsis when they do not fit,
  with a thin countdown line that lasts 6 seconds while the waiting count goes up in place.
  It shows only with no Infinitary window in front and the Notifications switch on, on the display under the pointer.
  A pointer on it pauses its time and the rest of the 6 seconds runs when the pointer leaves; resting there never swaps the pop for the list, and it stays clickable.
  The page names the pop whose time ended (`glance:pop-done:<n>`), so a word for a pop that has gone never retires the one after it.
  Pops that arrive meanwhile wait, and the same line says how many (`PopQueue`).
  A pop that stands in for a notification also notes its card as the one the newest notification was about,
  so the card overlay's key opens it (`noteNoticedCard`,
  docs/card-overlay.md,
  "Which card it shows").
  It is silent.
  A notification the glance took but never drew is never lost:
  when the page cannot load,
  refuses the drawing,
  or the display hides the glance before the pop reached the screen,
  the pop's time ends before the page drew it,
  the app quits,
  the system notification posts after all (`Pop.lost`);
  the page says a pop was drawn only when its words are on screen (`glance:pop-shown`),
  so a pop the open list or the overlay covers is still owed.
- **Clicks.**
  A pop or a card row opens the card overlay on that card, whether or not the overlay's key is on (`noteNoticedCard`, then `CardOverlayController.summonOn`), and shows it even when it only informs.
  The card belongs to the panel that receives it:
  a panel being opened reads it as its page starts (`inf:overlay:start`,
  `requestedFor`),
  one up or opening is told (`inf:overlay:target`),
  where the overlay's own key would close it,
  and a later click retargets the same panel;
  a panel that is only leaving settles its unsent words first and opens again on the latest card asked.
  A pop's click names the pop by its own number (`glance:pop:<n>`), so a row of the same card is only a row and never spends the pop.
  Where the desktop has no overlay,
  the click does what a notification's click does:
  the window opens on that card,
  and a window that was not restarted is told (`inf:cards:notified`),
  and it answers (`inf:cards:opened-notified`) once the card is in front or once it knows it cannot bring it,
  a failed read included;
  a window that cannot answer is covered by the timeout.
  A pop does what its notification's click does first (`opening`), which shows the first mate the notification is from when the window shows another.
  A switch of first mate starts the app's pages over,
  so it waits at that moment for a panel that is up to settle its unsent words (`ShellOptions.beforeSwitch`,
  `CardOverlayController.leaveAndWait`),
  and a click on the first mate already shown never waits;
  pops' clicks take turns,
  each showing its own first mate and opening its card before the next,
  after any switch already under way,
  a card the main window is to open being noted inside that turn,
  which lasts until a page of that first mate has answered for it, card in front or out of reach,
  or `NOTIFIED_OPEN_LIMIT_MS` passes for a window that never answers (`openNotified`),
  so a later click neither takes its place nor switches first mates under it,
  a pop whose switch was refused opens its card in neither the overlay nor the window (`openGlanceCard`),
  and a row the main window is to open takes the same turn (`Shell.inTurn`),
  and a row clicked on the first mate being left is dropped with it.
  A row belongs to the first mate the window shows and opens as it is;
  the rows of the one shown before are taken off at the switch (`NotchGlance.forget`),
  so none opens against the new one while its read is slow or refused.
  The rows are buttons a key presses (Enter or Space),
  and the arrows move between them;
  the glance's window never takes the focus,
  so the keyboard reaches the same cards through the overlay's own key,
  which a focused overlay does not hide the glance for (`personWindows`),
  and the same list,
  waiting cards and working tasks,
  through command search's Go to a waiting card or working task (`cards.listed`,
  read by `glanceShortlist.ts` as the glance reads it);
  the page's own keys serve a person who has the page focused,
  such as a screen reader's cursor.
  A working row opens the window on that task (`inf:tasks:show`).
  Only what is drawn takes clicks: the page reports the smaller of the shape asked for and the shape on screen, with the bar's rounded corners left out, and again when its move ends.

## Placement

On a notched Mac display it sits beside the camera housing,
a 44-point left wing and a 36-point right wing,
read from AppKit at start and on each display change (`cameraOn`);
the left wing holds the working count and the right the waiting one.
The right wing is shorter because macOS 27 draws the menu bar's hidden-items arrow at different places from one run to another:
in the run where it started 40.5 points past the housing,
a 44-point wing covered its left chevron,
and other runs saw it start further out,
up to 52 points (measured on notched MacBooks with the glance off and on).
The window that holds the open list and the pop ends where the bar ends,
so on a notched display they grow to the left only and nothing drawn or catching clicks reaches the arrow;
elsewhere the window is centred on the bar.
On any other Mac display it is a 120-point island as tall as the menu bar, hanging from the top centre.
On Windows it is a 120 × 28 island 6 pixels below the top centre.
Each display gets one frameless, non-activating window above full-screen apps and on every Space, out of Mission Control, the Dock, the taskbar and Alt+Tab.
On a Mac it is a `panel` window at screen-saver level able to sit over the menu bar,
and the app keeps its Dock icon (`skipTransformProcessType`);
on Windows it is a `toolbar` window at screen-saver level,
with clicks landing only on drawn shapes through `setShape`,
as the card overlay does.

## Hidden

Every title and line it draws passes `outsideWords`, as a system notification's words do (docs/private-details.md, "Words the system draws"), and draws again when that look changes.

It is hidden when both counts are zero,
an Infinitary window is in front,
the display shows a full-screen app or hides its menu bar,
or the screen is locked;
the system notification posts as it always did in those cases.
The display that shows the call's chip (a 240 by 44 chip at the same top centre and window level,
`chipDisplayId`) loses its glance while the chip is up,
and a notification for that display posts as the system notification.
On a Mac a display counts as covered when its work area has no menu bar strip (`macMenuBarHidden`).
A display with a camera housing has one more rule.
It counts as covered when the system's menu bar agent has a window exactly on its top strip:
the strip's corner, its width and the menu bar's height, which `shieldOver` checks. macOS keeps that strip in the work area during native full screen on such a display,
so the work area alone never shows it.
Measured on one MacBook Pro with a notch,
the agent's window was on that strip in native full screen,
and not with the menu bar showing or with a maximized window.
The window is a signal that the menu bar is hidden, not a rule about full screen:
other ways the system hides the menu bar were not run.
The window list needs no permission (`CGWindowListCopyWindowInfo`, owner, layer and bounds only, no titles).
Only a Mac with a camera housing reads it or listens for Space changes.
It has no poll and no read on a redraw:
while the switch is on, the glance reads the list once when the display set changes and on a Space change,
and once more a moment later when the Space has settled.
The read is synchronous on the main process and runs only on those events.
It is not bounded: a system call that hangs would hang it.
It took 58 ms at worst with 604 blank windows open, and 13 ms at worst with 304 (about 2 and 27 ms in the median), on one MacBook Pro; those are measurements, not a maximum.
With no strip in the work area the glance skips the read and forgets the last one, and keeps listening so the read resumes when the strip returns.
A redraw uses the last read,
the listener goes with the switch,
and when the list cannot be read the work area alone decides.
Older macOS versions, an external display, a menu bar that hides itself and Control Centre were not run.
On Windows a display is covered when the window in front has no title bar,
is not Windows' own desktop,
and fills that display's rectangle (`fullScreenWindow`,
`coversDisplay`),
so a borderless and an exclusive full-screen program both count and only the display they fill loses its glance.
Windows says when another window takes the front or the one in front moves or resizes,
which is how a program starts or ends full screen,
so while the glance has anything to say there (either count above zero) it listens for those events (`watchFront`,
a `SetWinEventHook` on the foreground and location-change events),
hides the covered display,
and brings it back when the program ends;
an event redraws only a display whose being hidden changed,
never one that stays as it is,
and only the window in front is read,
once for all displays and not at all while a lock or a window of Infinitary's own already hides every display;
a program that fills a display while another window has the focus is not seen (a known limit);
with both counts at zero nothing is listened to,
and no timer runs at any time,
as the plan's point 10 says.
On Windows, another app's always-on-top window opened after the glance can cover its open list (a known limit).

## Care

No timer or poll runs while idle,
and the one Windows watch runs only while the glance has something to say:
the glance redraws on a board or card change (`GlanceHost.refresh`,
called from the broadcast;
a read begun for another first mate than the one shown,
or whose board and cards came from two,
is dropped and read again),
a display change (which moves the window and the bar drawn in it together),
a focus change,
a lock or unlock,
a language change,
a pop and the switch.
The pop's countdown is a CSS animation, and the only timeouts are the pointer's rest and the pop's end.
Reduce Motion makes every move a cut: the shape does not animate and the countdown does not run.
The page speaks to the main process by one console line each (`glance:enter`, `glance:card:<id>`), which arrive whole and in order.
On Windows the page reports the smaller of the shape it is asked to draw and the shape it has drawn so far,
so the window catches clicks only inside the drawn shape,
as it grows and as it shrinks;
on a Mac a hidden window returns to passing clicks through.
Quitting takes the glance down as the quit begins and draws none after, so closing the other windows never makes it a new one (`NotchGlance.dispose`).
The window keeps no preload, never hears an app push, and is left out of `appWindows()` (`markNotchWindow`).

## Checks

- Unit:
  `src/main/notch/glance.test.ts` (a pop never drawn posts its notification,
  a quit leaving no window and drawing none,
  a stale pop-done retires nothing,
  a pop's click names the own first mate,
  the Windows watch redrawing only a changed display and reading the front window once or not at all,
  a display resize or a change of camera housing moving the window and the bar together,
  the list's rows going when the first mate shown changes,
  the shape,
  a hidden Mac window passes clicks),
  `src/main/cardOverlay.test.ts` (a click goes to the panel that opens or is up,
  never closes it,
  and a row queued behind a switch of first mate is dropped with it),
  `src/main/notch/host.test.ts` (a read for another first mate,
  or from two,
  is dropped),
  `src/main/shell.firstMates.test.ts` (the wait sits at the switch itself,
  for a view-only switch and for leaving the shown first mate too),
  `src/renderer/src/app/cardSearchRows.test.ts` (the keyboard list ranked from the board as the core holds it,
  with one board read across its changes),
  `src/renderer/src/overlay/overlayTarget.test.ts` (a click that comes while the overlay page starts is kept,
  the newest wins,
  and a card the project focus holds back still opens),
  `src/main/notch/view.test.ts`,
  `src/main/notch/placement.test.ts` (the right wing ends before the hidden-items arrow,
  notch,
  no notch,
  several displays,
  Windows,
  covered display) and `src/main/notch/state.test.ts` (which state shows,
  the pop queue).
- Page:
  `tests/browser/glance-page.test.ts` (counts,
  the right wing's own width,
  the 0.3 s rest,
  rows and their clicks and keys,
  the pop held and resumed under a pointer or a covering list,
  right to left on its physical sides,
  the shape the Windows window is given,
  only where drawn and with rounded corners).
- Journey:
  `tests/e2e/glance.spec.ts`,
  on a Mac (tagged `@mac-only` and skipped elsewhere:
  Windows has its own check below,
  and Linux has no glance):
  the switch,
  the counts,
  the list,
  a new card's pop in place of the notification,
  the same cards reached from the keyboard through command search,
  a click opening the overlay on its own card from two first mates,
  a second click replacing the card in the very panel already up,
  and unsent words surviving a switch of first mate.
- Windows:
  `tests/windows/glance-windows.spec.ts` on the exact build `INFINITARY_INSTALLED_APP` names (the workflow installs the run's own installer on a clean machine and takes the path from that install's removal entry;
  a run by hand names the build itself,
  so no other installed copy is picked up);
  it records that executable's digest,
  places the glance from its own display's rectangle and scale,
  hit-tests the bar's corners,
  the open list and the collapsed room above a window known to be underneath,
  clicks the measured row of a note that is not the overlay's default and reads which card shows,
  and hides and returns for a full-screen program in front;
  it covers the primary display only and the front window only.
- Scenarios run by hand on a real desktop,
  which a unit run cannot stand in for:
  a notched Mac's placement beside the camera housing,
  a windowed program that goes full screen while in front, where the glance steps away and returns when it ends,
  the pop read for its first mate, ask, card title and count at a tight fit,
  the card overlay's shortcut opening the card shown,
  redaction of made-up private details (distinct email addresses in a card title, a first mate's name and a task title) in the pop and the list, with the words around them left visible,
  the call chip's per-display notification fallback,
  and the hidden-items arrow pressed and its menu read with the glance at rest,
  with its list open and with a pop up;
  Windows' placement,
  hit testing and full-screen hide and return;
  where the card overlay is unavailable (a Windows PC whose overlay key another program holds as the app starts,
  or a Windows PC on Arm),
  a click on a pop opening that exact card in the main window;
  a click opening the card across first mates,
  with the chosen card still shown after the next board refresh;
  a click made while the overlay page is still starting;
  a click on a card the project focus holds back;
  a pop that cannot be drawn posting its notification once,
  and a click on that notification opening the intended card;
  and a remote first mate's unsent words,
  read back there after switching the view,
  and then a different reply,
  typed and not sent,
  read back there after leaving it.
