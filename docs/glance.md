# The glance

On a Mac and on Windows, two counts at the top centre of each screen say what waits on a person without switching windows: how many crew are working, and how many cards wait on them.
It is this computer's own, off until a person turns it on in Settings → General, beside Notifications, and it keeps nothing on screen when there is nothing to say.
Linux and the phone apps are unchanged: the phone's widget already shows the same two facts (`docs/phone-push.md`, "What the widget is told").

| Part | Where |
| --- | --- |
| The switch and its file | `src/shared/glance.ts`, `glanceFile` and `GlanceHost` in `src/main/notch/host.ts` |
| Where it sits on each display | `src/main/notch/placement.ts` (`placeGlance`, `macMenuBarHidden`) |
| Which state shows, and the pops one display owes | `src/main/notch/state.ts` (`glanceShows`, `PopQueue`) |
| The windows, the facts they react to and the clicks | `src/main/notch/glance.ts` (`NotchGlance`) |
| The page: one black shape, the counts, the list, the pop | `src/main/notch/page.ts` (`glancePage`, `readSignal`) |
| The words a display draws | `src/main/notch/view.ts` (`glanceView`) |
| The camera guides on a notched Mac display | `src/main/notch/guides.ts` (`cameraOn`) |
| The facts it reads | `glanceOf` in `src/core/phoneGlance.ts` |
| The row in Settings → General | `GlanceRow` in `src/renderer/src/settings/GeneralTab.tsx` |

## What shows at rest

Two counts, shown whenever either is above zero: crew working (`glanceOf`'s `working`, the tasks with an ember mark now) and cards waiting on you (its `open`, the open stack without minimized or ended cards).
They read the same record the phone's widget is told, so a window that views another computer's first mate shows that first mate's counts the same way.
A right-to-left language swaps the two counts.
The counts never move or hide while the shape is out.

## One shape

Rest, open and pop are one black shape that grows and shrinks, and the list and the pop grow downward under the counts.

- **Open on hover.**
  After the pointer rests on it for 0.3 seconds, or while the card overlay is up, it lists up to 4 waiting cards (what each asks, and its project) and up to 3 working tasks.
  It closes when the pointer leaves.
- **A pop for each new card.**
  It fires on the moments the app already notifies about, with the same words, and takes the place of the system notification on that computer: one line under the counts, about 288 points wide, what the card asks and its title, with a thin countdown line that lasts 6 seconds while the waiting count goes up in place.
  It shows only with no Infinitary window in front and the Notifications switch on, on the display under the pointer, and it is held while the pointer rests on it.
  Pops that arrive meanwhile wait, and the pop says how many (`PopQueue`).
  It is silent.
  A notification the glance took but never drew is never lost: when the page cannot load, refuses the drawing, or the display hides the glance before the pop reached the screen, the pop's time ends before the page drew it, the app quits, the system notification posts after all (`Pop.lost`); the page says a pop was drawn only when its words are on screen (`glance:pop-shown`), so a pop the open list or the overlay covers is still owed.
- **Clicks.**
  A pop or a card row opens the card overlay on that card, whether or not the overlay's key is on (`noteNoticedCard` and `noteAskedCard`, then `CardOverlayController.summonOn`), and shows it even when it only informs.
  With the overlay already up, the click shows that card there (`inf:overlay:target`), where the overlay's own key would close it, and a panel that is only leaving settles its unsent words first and opens again on the card; a pop's click names the pop by its own number (`glance:pop:<n>`), so a row of the same card is only a row and never spends the pop; where the desktop has no overlay it opens the window on that card.
  A pop does what its notification's click does first (`opening`), which shows the first mate the notification is from when the window shows another (a panel already up first settles its unsent words, `leaveAndWait`, since showing another first mate starts the app's pages over); a row belongs to the first mate the window shows and opens as it is.
  A working row opens the window on that task (`inf:tasks:show`).

## Placement

On a notched Mac display it sits 44 points beside each side of the camera housing, read from AppKit at start and on each display change (`cameraOn`); the left wing holds the working count and the right the waiting one.
On any other Mac display it is a 120-point island as tall as the menu bar, hanging from the top centre.
On Windows it is a 120 × 28 island 6 pixels below the top centre.
Each display gets one frameless, non-activating window above full-screen apps and on every Space, out of Mission Control, the Dock, the taskbar and Alt+Tab.
On a Mac it is a `panel` window at screen-saver level able to sit over the menu bar, and the app keeps its Dock icon (`skipTransformProcessType`); on Windows it is a `toolbar` window at screen-saver level, with clicks landing only on drawn shapes through `setShape`, as the card overlay does.

## Hidden

It is hidden when both counts are zero, an Infinitary window is in front, the display shows a full-screen app or hides its menu bar, or the screen is locked; the system notification posts as it always did in those cases.
On a Mac a display with no menu bar strip in its work area counts as covered (`macMenuBarHidden`); on Windows a display is covered when the window in front has no title bar, is not Windows' own desktop, and fills that display's rectangle (`fullScreenWindow`, `coversDisplay`), so a borderless and an exclusive full-screen program both count and only the display they fill loses its glance.
Windows tells nothing when a program starts or ends full screen, so while the glance has anything to say there (either count above zero), it checks every half second (`WATCH_MS`), hides the covered display, and brings it back when the program ends; a tick redraws only a display whose being hidden changed, never one that stays as it is, and only the window in front is read, so a program that fills a display while another window has the focus is not seen; with both counts at zero no timer runs.
The captain chose to keep this check, which departs from the plan's "no timer or poll while idle" only while the glance has something to say.

## Care

No timer or poll runs while idle, and the one Windows watch runs only while the glance has something to say: the glance redraws on a board or card change (`GlanceHost.refresh`, called from the broadcast), a display change, a focus change, a lock or unlock, a language change, a pop and the switch.
The pop's countdown is a CSS animation, and the only timeouts are the pointer's rest and the pop's end.
Reduce Motion makes every move a cut: the shape does not animate and the countdown does not run.
The page speaks to the main process by one console line each (`glance:enter`, `glance:card:<id>`), which arrive whole and in order.
On Windows the page reports the shape it is asked to draw, never one measured mid-move, so the window catches clicks only inside the drawn shape even while it shrinks; on a Mac a hidden window returns to passing clicks through.
The window keeps no preload, never hears an app push, and is left out of `appWindows()` (`markNotchWindow`).

## Checks

- Unit: `src/main/notch/glance.test.ts` (a pop never drawn posts its notification, a pop's click names the own first mate, the Windows watch redrawing only a changed display, the shape, a hidden Mac window passes clicks), `src/main/cardOverlay.test.ts` (a click shows its card in a panel already up) and `src/main/notifiedCard.test.ts`, `src/main/notch/view.test.ts`, `src/main/notch/placement.test.ts` (notch, no notch, several displays, Windows, covered display) and `src/main/notch/state.test.ts` (which state shows, the pop queue).
- Page: `tests/browser/glance-page.test.ts` (counts, the 0.3 s rest, rows and their clicks, the pop, right to left, the shape the Windows window is given).
- Journey: `tests/e2e/glance.spec.ts` (the switch, the counts, the list, a new card's pop in place of the notification, a click opening the overlay on its own card from two first mates, and a second click showing another card in the panel already up).
- Windows: `tests/windows/glance-windows.spec.ts` on the exact build `INFINITARY_INSTALLED_APP` names, never an installed copy found by its uninstall entry; it records that executable's digest, uses a real pointer and click on the bar and a row, and covers the primary display only.
