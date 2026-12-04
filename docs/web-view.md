# The web view

The Mac that runs Infinitary serves the window's own page over HTTP, and a browser, on this Mac or another device on the same private network, draws it and uses it, with this Mac doing the work.
It is a second transport for the window's API beside Electron's IPC: the same requests and pushes, as JSON frames over one WebSocket.

## Turning it on

Off unless the run sets `INFINITARY_WEB_VIEW`:

- `1` serves loopback (`127.0.0.1`) alone.
- One private address of this Mac, such as its Tailscale `100.x` address, serves loopback and that address.
  The address goes through `listenAddresses` (`docs/connection.md`, "When and where it listens"): private ranges only, never a wildcard, never a public address, and only an address on one of this Mac's own interfaces now.

`INFINITARY_WEB_VIEW_PORT` names the port (47624 by default).
There is no setting screen yet; see "Not done".
The run prints each link once, in the main process's log: `[infinitary] web view: open http://<address>:<port>/#token=<token>`.

## Who gets in

- **The token.**
  Each run makes a new 192-bit token, held in memory and never written.
  The page reads it from the address's fragment, which a browser sends nowhere, sends it as the socket's first frame and removes it from the address bar.
  A socket that has not said hello with the right token in 10 seconds, or says it wrong, is closed; the comparison does not depend on how much matched.
- **The page is the app's own public bundle**, served to anyone who can reach the port; it carries nothing of the person's.
- **Host and Origin.**
  A request whose `Host` is not an address, `localhost`, a one-label name or a `.ts.net` name is refused (421), which stops a page of another site reaching the port by a name of its own.
  The socket's upgrade must carry an `Origin` equal to `http://<its own Host>`.
- **At most eight pages** at once.
- **Only the core's channels.**
  `src/main/webView/webView.ts` forwards a request only if its channel is in `CORE_INVOKE_CHANNELS` and not in `PROGRAM_ONLY_CHANNELS`, to `shell.dispatch`, which validates it against the contract as the desktop window's does.
  The channels that are this computer's window's own (windows, system dialogs, folder pickers, microphone, Reset, Quit, joining another Mac) are answered with what a browser can honestly say, or refused with "This is not available in the web view".
  No plain HTTP listener is added for the connection or the pairing: this door is separate from `docs/connection.md`, which still refuses any request with an `Origin`.

## A page that is not a secure context

A browser defines `crypto.randomUUID`, `navigator.clipboard` and `navigator.mediaDevices` only on `https` or `localhost`.
The web view is opened over plain `http` at a private address, so on another device none of them exists, and an unguarded call throws.

- Ids come from `randomId()` (`src/shared/randomId.ts`), which falls back to `getRandomValues`; the renderer never calls `crypto.randomUUID` itself.
- Copying words goes through `copyText()` (`src/renderer/src/clipboard.ts`), which falls back to `execCommand("copy")`.
- Copying a picture needs `navigator.clipboard.write` and says so when it is missing; the microphone is already guarded (`voiceInput.ts`).
- The design system's fonts are built as files, never inlined as `data:` URLs, because the page's `font-src` is `'self'` and the frame scheme and a browser enforces the same policy the window does.
  The policy is not widened.
- The tab's icon a browser asks for (`/favicon.ico`) is answered `204`, not `404`.
- A new renderer call to a browser API that a secure context gates needs a guard of this kind.

## What the page tells the host

The page reports its own problems, so the person does not copy them from a console.
`src/renderer/src/webView/clientLog.ts` takes `console.error` and `console.warn` (the page's own console still prints), uncaught errors and unhandled promise rejections.
Each line is cut to 2,000 characters, has the run's token and anything shaped like a secret replaced with `[redacted]` (`redactLogText`, `src/shared/webView.ts`), and goes as a `log` frame on the socket after the hello.
Lines wait until the socket is open; the page sends at most about five a second (a burst of twenty), and keeps its last hundred.

The host (`src/main/webView/webView.ts`) redacts and cuts again, keeps a line once however often it is sent, allows each page sixty lines in ten seconds (the rest become one "not kept" line) and writes each one to its log:

`web view client [<address> page=<id>] <level>: <text>`

The address is the page's own; the id is new on each load; the level is `error`, `warn`, `uncaught` or `rejection`.
The host holds the last 500 lines across pages.

To read them, send the run's token as a bearer:

`GET /web-view/client-logs` with `Authorization: Bearer <token>` answers `{ "clients": n, "lines": [...] }`.
`?limit=n` bounds it (100 by default, 500 at most).
`?refresh=1` first asks every open page, with a `logs-wanted` frame, to send again what it still holds, and waits under a second, so a line the rate limit dropped can still be read.
It answers `401` without the token, and sets no CORS header, so a page of another site cannot read it.

## How it is built

- `src/main/webView/webView.ts`: the server (static files from the built renderer, the socket, the checks above); `start.ts` reads the setting and answers the window-only channels.
- `src/main/ipc/index.ts`: `onPush` gives the server every push a window hears.
- `src/shared/webView.ts`: the frames, and the redaction of a logged line.
- `src/renderer/src/webView/clientLog.ts`: what the page reports.
- `src/renderer/src/entry.ts` is the page's first script: with Electron's preload present it loads the app as before; in a browser `webView/webBridge.ts` builds `window.infinitary` with the preload's own `createApi` over the socket, so every answer and push is validated against the contract by the same code.
  A page whose connection returns after a drop reloads, since it missed pushes.

## Not done

- A setting and a pairing flow in the app (the token is printed, not shown in a screen).
- Plugin panels and card frames, which draw in the `app-frame:` scheme a browser lacks; the page logs a warning for each (`"Activity" could not be mounted`).
- The window's own keys, system file pickers, dropped file paths, voice and notifications.
- The task browser's pictures reach a page through the same viewer a window uses but were not exercised in a browser.
- TLS: the traffic is plain HTTP, so use it on loopback or a private network such as a tailnet, which encrypts it.
