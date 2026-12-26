# The browser door

A browser the captain pairs opens their first mate as the desktop window does: the same window, drawn from the same build, as a view of the first mate's computer.
It comes in at the browser door, a listener of its own beside the device door (`docs/connection.md`), which keeps refusing every browser.

## Where it listens

The door listens at one fixed port,
`BROWSER_DOOR_PORT` (47624,
`src/shared/browsers.ts`),
and only while a browser is paired or a link to pair one is open (`startBrowserDoor`,
`src/core/connection/browserDoor.ts`).
A browser keeps its key for one origin, so the port never moves.

- **On the first mate's computer**: plain http on 127.0.0.1 and ::1, answered as `http://localhost:47624`, which browsers treat as a secure origin.
- **At the computer's Tailscale name**: https with TLS 1.3 on the Tailscale app's own addresses, with the certificate that app gives for the computer's name (`Self.DNSName`, offered in `CertDomains`).

It never listens on a wildcard, a public or another private address.
A paired browser counts as another computer's window, so an administrator's policy that allows no `computer-windows` (`docs/managed-policy.md`) keeps both listeners closed.

A link is handed out only at an origin the door holds the port at once it follows the open link (`HomeBrowserDoor.invite`,
`BrowserDoor.serves`):
on this computer,
127.0.0.1 and ::1 both,
or ::1 missing because the computer has no IPv6 loopback.
While another program, such as another account on this computer, holds the port there, + A browser says so and offers no link on this computer, since that program's page would read the code.
The door holds loopback whole or not at all:
while another program holds 127.0.0.1 or ::1 at the port,
it listens at neither,
so that program cannot pass a page of its own challenges from the door to sign with a paired browser's key.
The limit that remains:
while Infinitary is closed,
or while that program holds the port,
a page it serves at `http://localhost:47624` is the door's own origin to the browser,
and can use the key kept there,
though it reaches no first mate with it.

### The Tailscale app's certificate

`HomeBrowserDoor` (`src/core/browsers/homeBrowserDoor.ts`) reads the Tailscale app on this computer every minute while a browser is paired or a link is open,
and never otherwise (`tailscale status --json`,
`src/core/browsers/tailscaleApp.ts`).
Settings -> Devices says where that leaves a browser on another device:

| The Tailscale app | Settings says |
| --- | --- |
| Not running here | To run it and turn on HTTPS certificates |
| Running, with no certificate domain | To turn on MagicDNS and HTTPS in Tailscale's DNS settings, with a button that opens them |
| Offering a certificate, none fetched yet | That the computer's name will appear in public certificate logs, with Get the certificate |
| Fetching, or refused | So, with Try again after a refusal |

Only the captain's press on Get the certificate asks the Tailscale app for one (`tailscale cert`), since Let's Encrypt writes every name it certifies into public certificate logs.
The certificate and its key are kept 0600 in `userData/browsers/`, and renewed by the same command once they are within 30 days of expiring.
An unpackaged run reads `INFINITARY_TAILSCALE_APP_BIN` in place of the installed app,
and every test run sets it to `none` unless a test names its own stand-in (`CLOSED_OWNER_READS`,
`tests/helpers/closedRun.ts`).

## Pairing

In Settings -> Devices, + A browser makes a one-use link,
open ten minutes:
`http://localhost:47624/pair#<code>` on the first mate's computer,
and the same at the Tailscale name,
with its code to scan,
while the door serves that name.
The code rides the fragment, which no browser sends to a server.
A view on another computer offers only the Tailscale link, since localhost there names that computer.

The page the link opens makes a P-256 key with WebCrypto,
non-extractable,
keeps it in the origin's IndexedDB (`src/web/browserKey.ts`),
and sends its public half with the code and its own name,
such as "Chrome on a Mac",
to `POST /browser/pair` (`BrowserPairing.claim`,
`src/core/browsers/browserPairing.ts`).
`BrowserPairing` is the one writer of `userData/browsers/browsers.json`, which keeps each browser's id, name, public key and when it paired; a link is kept in memory as its code's SHA-256 alone.

Settings -> Devices lists each browser, whether a tab of it is open now, and Remove.
Remove takes its key off the list before anything hears of it, and the connection closes its tabs in the same call with `unpaired`; the page then forgets its key and says so.
A tab closed before Remove still holds the key:
when it opens again,
its challenge names its browser,
the door answers `not-paired`,
and the page forgets the key and says it is not paired,
rather than dialing again.
Those last words take the whole page,
so the window's scripts draw nothing over them however late they arrive (`endWith`,
`src/web/bridge.ts`;
`tests/e2e/browser-door-reopened.spec.ts`).
Leave in the browser's own Settings takes it off the list the same way.
The list is one Tab stop (`docs/keyboard.md`).

## Who gets in

Every refusal happens before any frame (`admitBrowser`, `src/core/connection/browserAdmission.ts`):

| The request | Answer |
| --- | --- |
| Names a Host that is not one of the door's own (a name that only resolves here, DNS rebinding) | 421, and 403 on an upgrade |
| Carries an Origin that is not the origin of that Host | 403 |
| Asks for a challenge, a pairing or the connection without that Origin | 403 |
| Names a challenge the door did not give that origin, already spent or older than 30 seconds | 401 |
| Names a browser not paired now, or a signature its key did not make | 401 |

Each connection asks `POST /browser/challenge` for a fresh nonce and signs `infinitary-browser-door 1`,
its origin and the nonce (`browserProofText`),
then opens `/connection` with its id,
the nonce and the signature.
A nonce opens one upgrade at most, whatever its signature.
`src/core/connection/browserDoor.bounded.test.ts` runs the rule over every combination of Host, Origin, path, challenge, browser and signer up to its bound.

The door hands the socket to the connection as a view (`acceptBrowser`, `src/core/connection/connection.ts`), which checks once more that the browser is paired now.
A browser asks as a phone does: it is the captain, reaches only `reach: "views"` channels, and never opens the secrets page.

## The page

The door serves the window's own build, `out/renderer`, and `out/web/bridge.js`, the page's entry built on its own (`scripts/web-bridge.ts`).
Its page (`browserPage`, `src/core/connection/browserPage.ts`) carries the window's content security policy with `connect-src` naming only the door's own origin, and `frame-ancestors 'none'`.
Every answer says `nosniff`, `no-referrer`, and same-origin for its resources and its opener.

The bridge (`src/web/bridge.ts`) runs before the window's scripts and gives them what the preload gives the desktop window:
`createApi` (`src/preload/api.ts`) over the connection (`DoorLink`,
`src/web/doorLink.ts`),
with the hello a desktop view sends,
its pushes and its `live` frames.
A dropped connection dials again with a fresh challenge; an `unpaired` close ends the page.
A `controlOff` close,
while an administrator's policy asks for a yes on this computer,
keeps the key:
the window says control is off as a computer's window does,
and dials again at the slowest wait,
and the yes there names the browser by its name in the list.

## What stays with the app

A request the desktop app's own program answers is answered in the page (`answerHere`, `src/web/standIns.ts`), in the way that hides what a browser cannot do:

- no dictation (`voice:recognizer` says none and its switch reads off, so Settings and settings search draw no Dictation row), no card overlay key, no Dock, Start at login or updates of its own;
- the window's look kept in the origin's storage, as a desktop view keeps its own;
- the browser's own file picker and downloads in place of the desktop's dialogs and Downloads folder;
- the browser's own file picker for a page the captain holds that asks for a file (`FilePicks`,
  `src/web/filePicks.ts`;
  `docs/task-browser.md`,
  "A page that asks for a file"),
  in the newest tab of that browser,
  and none when that tab was not just pressed,
  since a browser opens its picker only after a press (`tests/e2e/browser-door-page-file.spec.ts`);
- no Minimize, Maximize or Close window buttons, and no Open Screen Sharing beside a Mac's permission question (`inBrowser`, `src/renderer/src/design/core/desktop.ts`);
- the keys the window takes anywhere, matched in the page.

What the first mate's computer takes from a window, such as notes on a card or files with a choice, the page reads from the welcome by the same function a computer that controls it does (`homeTakes`,
`src/shared/homeTakes.ts`),
so a browser offers it too.
It leaves out what only the desktop program can carry out: resetting Infinitary, an administrator step, moving the first mate to another computer, and dictation from a panel.
Each field it never says is named with its reason (`BROWSER_NEVER_SAYS`,
`src/web/thisMac.ts`),
and `src/web/thisMac.test.ts` fails when a computer's window has one the page neither says nor names.

## Pages it would open

A page the first mate opens for a request, such as a sign-in's, reaches every tab and computer that controls it, and opens in a new tab here (`HomePages`,
`src/web/homePages.ts`).
Only the tab that was just pressed opens it, and never one a welcome sent again after a drop.
When the browser blocks it, a strip at the bottom of the window shows its address to press (`showBlockedPage`,
`src/web/blockedPage.ts`).
A page cannot listen for a sign-in whose browser returns to the first mate's own loopback address,
so until that sign-in ends, Settings → Integrations asks for the address the browser ended on (`docs/view.md`, "A sign-in that returns to the first mate's computer").

A message with many pictures or long files leaves the page in parts, packed by the function a computer uses (`packInvokeFrames`;
`docs/connection.md`,
"A request longer than a frame").

## Watched pages and calls

The page keeps two rules of a window over a connection with the desktop program's own code:

- **A task's browser.**
  Its pictures come to the window that watches it,
  and the page asks for each watch again on a new connection,
  since the first mate forgot it with the last one (`BrowserWatches`,
  `src/main/view/browserWatches.ts`;
  `tests/e2e/browser-door-page-file.spec.ts`).
- **A call with the first mate.**
  The tab plays the voice and opens this browser's microphone under the browser's own permission.
  When the connection drops,
  the page ends the call in the window,
  which gives the microphone back and says The call dropped (`CallsOverLink`,
  `src/main/callsHere.ts`;
  `tests/e2e/browser-door-call.spec.ts`).

## Frames

A browser cannot load the desktop's `app-frame:` scheme,
so the door serves that scheme's hosts to each paired browser under `/frame/<key>/<host>/` (`BrowserFrames`,
`src/main/frames/browserFrames.ts`),
and the page's policy names `/frame/` wherever the window's names the scheme.
The key is random, made by the home for that browser while it is paired, and said in that browser's welcome (`frameKey`), before any push, so every card drawn after it loads from it.
Removing the browser forgets its key and ends its mounts; the app's next start makes a new one.

- A card body with a script or a project's typeface,
  and a panel,
  mount through `inf:browsers:frame-mount` and `inf:browsers:frame-unmount` on the browser's own connection:
  the window's frame mounts (`FrameMountRegistry`),
  held by that browser,
  which alone reaches them,
  and ended when its connection drops.
  A card's code library is read, checked and put in its document first, as in the app;
  a binary file it names is asked for on the browser's own connection (`inf:cards:library`).
- A served document keeps the desktop's policy with each scheme address at the browser's base,
  its inline scripts' hashes made again for the addresses they now name,
  and `sandbox allow-scripts` in its policy,
  so it has no origin even opened outside its frame.
  Its import map names each pinned module at the scheme's address its modules import,
  mapped to the base,
  since a browser maps a whole prefix only for schemes of its own;
  module bytes are never changed,
  so their integrity pins hold.
- A `srcdoc` card body the window writes itself (`windowFrameDocument`,
  `src/shared/browserFrames.ts`) loads its pictures,
  typefaces and policy from the base,
  while its scripts and `data-inf-` names stay at the scheme,
  so their hashes and the names they match hold.
- A frame's message reads its addresses back at the scheme (`windowFrameMessage`),
  and the window maps one again only where it loads it (`windowFrameText`):
  the picture viewer,
  the task files,
  a marked copy,
  a sound clip,
  a mount's frame.
- Every message the window sends a frame goes through `postToFrame` (`src/renderer/src/plugins/frames/postToFrame.ts`),
  which maps each scheme address it names to the base,
  so a panel loads the pictures its reads name.
  `scripts/frame-addresses.ts`, part of `pnpm check`, refuses a load site or a frame post that skips the mapping.

Every frame answer says `nosniff` and `cross-origin` for its resources,
so the frames' opaque origin reads it,
and comes only to a request whose `Origin` is the frames' `null`,
the door's own or absent.
The file viewer is the desktop program's still: a card file a browser opens says it cannot be viewed here.

## Focus in a browser

The app has Chromium refuse a frame's script the window's focus (`FRAME_ALLOW`; `docs/ui-plugins.md`, "Focus and the frames").
Chrome and Edge from version 158 refuse it too, except for about five seconds after the captain's click or key in that frame, which the window does not spend there (below).
Safari, Firefox and older Chromium let a card's or a panel's script take focus,
and with it the keys typed next and everything the window takes only from the frame that holds its focus:
a link, words for the message box, a step to the card's default button, a panel's task moves.

So in every paired browser the window asks for proof (`guardFrameEntry`, `src/renderer/src/plugins/frames/frameEntry.ts`; `framePress.ts` beside it).
A frame counts as holding focus only when the captain pressed in it, when Tab moved into it, or when the window moved focus there.
Each press or Tab explains one move.
A frame's bridge says its presses on a channel it hands the window with its first message, before any other script of the document runs,
so a script cannot speak on it.
It says there too when its window gains and loses focus, because Chromium goes on naming a frame the window put focus on after focus moved into another (`docs/keyboard.md`, "Cards and frames").

- The window's own move is a `focus()` on the frame element, from wherever in the window it comes, and says itself that it was one: Firefox tells the page nothing of it.
- A Tab never says where it went.
  The first frame that gained focus since the Tab is the one it went to, and a frame that has focus after it took it.
- A Tab that stays in the page, or in the frame it was pressed in, has made its move.
- Each word carries the time of the press, Tab or focus it tells of, because a busy frame says it late: a press from before focus moved on explains nothing.
- Firefox names the frame only a moment after the page heard its window lose focus, so the window looks again then.
- A press and what it asks for come by two ways, in no order, so before the window refuses a link or a button it waits, a second at most, for the frame to say its presses.
- Focus a script takes goes back to what had it, once the frame has said which presses it began or a second has passed.
  A frame that already took focus, or still owes an answer, gets a tenth of that.
- A frame that takes focus while the captain types, or from another frame, may have read a key.
  Nothing it asks for counts until its next document, even after a press in it.
  The captain counts as typing until the page has heard no key for two seconds in which it could: a frame can stall the page and take focus while keys wait.
  The page cannot hear words begun while a frame stalls it, so a frame's bridge also says each key it heard, never which:
  a key from after the captain's last act and before any act of theirs put focus in that frame was not meant for it.
  That act counts from when the captain pressed, even when a stalled page hears of it late.
  On a touch screen focus can move only as a tap ends, and then it counts from when the page hears of that.
  Time in another program is no typing, so a card that takes focus meanwhile only gives it back.

What remains:

- A key typed in the moment before focus goes back can be lost, or land in the frame.
  While the captain types, nothing that frame then asks for opens.
  A script that opens its document anew silences the bridge, and then the first words after two seconds without typing can land there uncounted.
- A screen reader that moves focus into a frame with no press and no Tab is sent back; F6 and Tab reach every frame.
- A script that takes focus again and again, and keeps its page busy each time, can still catch keys, up to a tenth of a second at a time.
- In Chrome, Edge and other Chromium browsers, after the window's own move into a frame, focus another frame takes is seen only once that frame speaks.

The app's other guard, `guardFrameActivation`, does not run in a browser.
It spends the captain's click so no frame can use it, but there the page opens links itself, which the browser's popup blocker allows only while that click is unspent.

`frameEntry.bounded.test.ts` checks the rule over every order of four acts, in a page that hears what Chromium tells it and one that hears what Firefox does,
`tests/share-page/frame-focus.spec.ts` in Chromium, Firefox and WebKit,
and `tests/e2e/browser-door-focus.spec.ts` with a card in a paired tab.

