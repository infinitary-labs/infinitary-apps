# The Android experiment

`android/` holds an unsupported Android app that joins a computer the way the iPhone reader does.
It is a Kotlin and Jetpack Compose project built with Gradle, kept beside `ios/` and outside every release.
Only its own CI job builds and tests it ("Its tests"); no journey or release does, and the docs site does not name it.

## What it does

It carries the iPhone reader's everyday features, laid out with Android's own pieces.
Join scans the code under A phone in Devices with Google's code scanner, or takes the pasted link, and opens `infinitary://join` links handed to it.
The scanner's screen lives in a module Play services downloads, so the manifest asks for it at install (`com.google.mlkit.vision.DEPENDENCIES`), and the first scan on a phone does not wait on that download.
A scan hands the app the link as the computer wrote it, with each address percent-encoded; `JoinLinkTest` holds that form.
Home shows the cards waiting on the person one at a time in a pager, with each card's choices, or its one Got it or Done button when it has none, a reply field and the message box that gives the first mate a task ("The message box").
Tasks groups the board the way the Now panel does (`src/shared/nowPanel.ts`), and a row opens the task's record ("The task record").
Activity lists the computer's recent feed, and Settings lists the computers and then the iPhone's sections (see Settings).
A choice whose effect opens something on the computer says to do it there, as on the iPhone.

## The task record

A task row opens its record as a sheet that follows the iPhone's (`docs/ios.md`, "Talk and tasks"; `TaskSheet.kt`, with its rules in `RecordRules.kt`): the Mac's status pill with its reason and the key, the title, and an Info tab, plus a Crewmate tab once a crewmate has started on the task (`hasCrewmateTab`).
Info shows what needs attention (an interruption or a failure and its plain problem), the goal, the model and what the task waits on.
The Crewmate tab reads the redacted session from `inf:tasks:crewmate` and the running turn's words from `inf:tasks:crewmate:live`, opens at its end and follows it while the captain reads there, folds each tool's result under its call and reads the whole text when the fold opens.
It ends with the Mac's status line, Working with how long the turn has run and Stop, Paused, Waiting on you or Idle, then the message box, which steers the crewmate; a closed task shows its session as it ran with no box.
The open record reads again once a second and no hidden record does.
Info ends with the Mac's record bar (`recordBarOf`, `TaskRecord.bar`): Drop task, or Decline for the first mate's question, at the leading edge, and Start, Try again, Starting, Start again, Continue, Show the card or Done at the trailing edge, from the task's typed fields only.
Continue is offered only when the computer marks a task Interrupted, such as after recovery, and runs `continue-task`.
Start, Try again, Start again, Continue and Drop task run the computer's own `inf:task:run` moves; Stop and Steer use `inf:task:interrupt` and `inf:task:steer`.
Drop task asks once in the computer's words, naming the parts, the tasks waiting on the work and the ones working, and sends the effects the captain read, so the computer drops only what still matches.
Show the card asks the computer to show it again, then takes the captain to Home with that card.
A refused move says why in the record's foot.
Unlike the Mac's, the record stays open after a move, since it already shows the result.
The record leaves out the iPhone's Cards and Activity tabs, Tags, Project, Parts and the More row, the steer's pictures and files, and the tool results' pictures.
`RecordRulesTest` and `TaskActionsTest` hold these rules against task rows shaped as the computer sends them.

## Several computers

The app keeps every computer it joined and shows one at a time, as the iPhone does (`docs/ios.md`, "Several computers"; `KeptMacs` in `net/KeptMacs.kt` follows `PhoneKeptMacs.swift`).
A computer is named by its key pin, so joining one again replaces its record, and joining a new one shows it and keeps the one before.
Settings lists the computer shown, with its reach and a Leave button while it is in reach or a Forget button while it is not, then each other kept computer with a mark: Answers now, Not answering from here, or Looking while the app finds out.
The app looks at the others on each visit to Settings and each change of network, and a tap on one shows it.
The app never switches by itself, whatever a computer's reach.
Add another computer opens the join screen over the computer shown, which stays kept and connected, and Cancel or Back returns to it.
Leave asks the computer to take this phone off its list; Forget clears the computer here alone.
Each drops only that computer and shows the next one, or the welcome screen when none is left, and neither touches the Theme.
A computer that removes this phone is dropped alone, and a line names it while another shows.
The app saves the list whole in one record, and a phone that kept one computer before reads it as that computer, shown, with no new join.

## Settings

Settings opens with the computers (see Several computers) and then lists, in the iPhone's order, General, Appearance, the computer's own pages, Integrations and Devices.
A computer's page shows only where that computer answers it, so a computer that refuses a page leaves its row off, and the sample shows none of them.

- **General** shows the computer's own update (`inf:home-update:status`, `install` and `later`): its version, an update offered, and Update, which asks first and names the work that finishes before the restart.
  It also opens Android's own language page for Infinitary, since the language is set per app on the phone and the computer keeps its own.
  The version and the privacy policy sit at the foot of the list.
- **Appearance** keeps the phone's own look on the phone alone: Device, Dark or Light, a built-in color theme, or one of the person's own (Yours).
  The built-in themes come from `src/shared/colorThemes.ts` through `scripts/generate-phone-theme.ts`, which also writes `BuiltInThemes.generated.kt`; the person's own themes come from the computer's `inf:settings:own-themes:get`, worked out there with none of the math repeated here, and are kept per computer in `Saved`.
  A card's web page takes the same color theme.
  A switch groups the crew animation by project on the computer (`inf:settings:crew-grouping:get` and `set`) when the computer takes it and has two projects of the person's own or groups already.
- **Projects, Intelligence, Runbooks, Usage and Automation** are the computer's own Settings pages.
  The phone reads what the computer's page reads and hands it to the computer's own row rules, which `SettingsWords.generated.js` carries (the same script the iPhone runs, copied at build time from the iPhone app's copy and run in a WebView that loads no page).
  The phone draws the rows back and changes only through the computer's existing actions: Pause and Resume, Pause all, turning a draft on after its review, a project's delivery, whether it asks first, rigor and cost limit, a runbook's switch, and Usage's period and unit.
  No rule or sentence of those pages is written a second time in Kotlin.
  A phone that only reads shows the pages and enables no change.
- **Integrations** shows Google: signed in or not, the computer's one next step for the client (set up again, the Google Cloud pages that mark it for agents or turn services on, sign in again for Drive) and Sign in or out.
  Signing in shows Google's notice word for word from `GoogleWords.generated.kt`, written by `scripts/generate-phone-contract.ts`, and sets up the person's own client by handing its file to the computer, which keeps the secret.
  The sign-in runs on the computer, which opens its page here; the browser comes back to this phone's own loopback address, which passes that one GET to the computer (`inf:integrations:sign-in-return`), or the person pastes the address the browser ended on when the phone cannot listen.
- **Devices** shows Notifications, as before.

The phone's hello lists `crew-grouping`, `automation-several-times` and `sign-in-return` besides the two it listed, since it now reads and sets each of them.

Left on the iPhone for now: Secrets approvals and Take over in Devices, and Apple's push registration, which have no Android counterpart yet.

## The sample

The first screen's **Look around a sample** row, below the ways in, opens the iPhone's made-up computer (`docs/ios.md`, "The sample"), so a person without Infinitary on a computer yet can see what the app does with no pairing and no network.
`SampleHome` (`net/SampleHome.kt`) follows `PhoneSampleHome.swift`: the same garden club, three cards (two with choices, one note with its own Got it) and four tasks, and the `phoneSample*` catalog words in the phone's language.
A `Session` given a `SampleHome` answers its own frames on this phone instead of dialing, so Home, Tasks, Activity and Settings draw it as they draw a joined computer.
It keeps nothing and starts nothing: no key, no kept computer, no notification ask or service, and a relaunch returns to the first screen.
Answering a card takes it off the stack and moves its task to Done, a reply joins the card's thread with one fixed answer, a message to the first mate stands in the last turn with the same fixed answer as its reply line and goes nowhere, and any other ask, such as Start, Stop or Steer, is refused with a line saying the sample cannot do it.
A line under the top bar says it is a sample with **Leave the sample**; Settings shows only the sample, with the same control and no notification section.
Leaving, or joining a computer, returns to the first screen.
`SampleHomeTest` holds the sample's answers.

## Card threads

A card with a thread has a back, as on the iPhone ("Cards on the phone" in `docs/ios.md`).
The shown card reads its thread once, again each time the computer comes back in reach, and follows the numbered `inf:cards:thread` pushes; a push that arrives while a read is out is the newer and stays.
The face's foot holds the latest line: who wrote last in their color, the newest words, then working while the card's author is at work (the first mate's turn for its own cards and the ones it answers, otherwise the card's task running), the author's replies new since the back last showed, with a dot on the chevron, or how many messages there are.
A tap turns the card over to the thread, whose head holds Card, the thread's count and the title.
The card's body stays drawn while the thread shows, so turning back rebuilds nothing, and a revision that arrives while the thread shows puts a dot on Card and the word updated.
A card revised since the person last saw it carries the revised line under its title (revised or rewritten, how many parts are new and how many removed), and its body draws a change bar by each new part.
The rules live in `CardThread.kt`, which `CardThreadTest` holds.

## Photos and notes on a card

A card's reply field takes a photo from the library or the camera, and a card the first mate answers takes notes, each reaching the computer as on the iPhone ("Cards on the phone" in `docs/ios.md`).
The photo button opens a menu of the photo picker and the camera; the camera writes one file in the app's own cache through a file provider that nothing else is handed, and the app reads and deletes it.
A photo is turned upright by its orientation, scaled to 2,048 points on its longer side and saved as a JPEG at 85, and one that still passes 5 MiB, or whose base64 passes 7,500,000 characters, is refused with the catalog's words (`PhonePhoto.kt`); a reply holds four.
Point at lights the card's body so a tap picks a whole part, and selected words offer Annotate beside Copy; either opens the note editor at the card's foot, where the comment may stay empty and Queue keeps the note.
A note on a part already noted replaces the earlier one; the queue lists each note with Edit, which scrolls the body to its part, and Remove, and says when a part has changed since.
Send takes the words, the pictures and every queued note as one `inf:cards:reply`, and a refusal leaves all of them in the field.
The hello lists the changes `card-annotations` and `choice-attachments`; a computer that names them, or is on major 16 or newer for notes, takes the field's pictures and notes with a choice, and an older one holds the choice's buttons with the iPhone's words until they are sent as a reply.
The rules live in `CardCarry.kt`, which `CardCarryTest` holds.

## The message box

The message box at Home's foot takes words and up to four photos for the first mate, and keeps the last turn above it, as the iPhone and the Mac do (`docs/composer.md`, "The last turn"; `docs/ios.md`, "Talk and tasks").
Its photo button is the reply field's own menu of the photo picker and the camera, and each photo is prepared by the same rules ("Photos and notes on a card").
Send sends `inf:converse` with the words and photos as one object; while the computer lets this phone only read, the button is gone and the words go alone as one string, which a version split still takes (`READ_ONLY_ASKS`, `src/shared/contractFeatures.ts`).
The box clears at the tap and the message stands at once as the newest round, marked Sending… until the computer has it; a refusal puts the words and photos back in front of anything added since and says why under the strip.
The strip reads `inf:conversation:last-turn` with each welcome and again on each `user_turn` and `firstmate_reply` event, so a message sent from the Mac shows here too.
It shows the last two rounds, the older at half strength: the captain's words in a grey bubble on the right, "A picture" for photos alone, struck through when taken back, and the first mate's reply line beside its mark on the left, in the danger color for a failed turn, or Working… while it answers.
The iPhone's Conversation, Revert and Edit, its 15-second fade of the older round and its card rounds (`inf:conversation:thread`) are not built.
In the sample a message gets the fixed answer as its reply line.
`LastTurnTest` and `SampleHomeTest` hold these rules.

## Tablets

The same APK installs and runs on an Android tablet: the manifest limits no screen size, orientation or hardware, and the build makes one universal APK.
On a wide screen the message box and its last turn keep the iPhone's 560-point reading column (`PhoneColumn`) at the centre; cards, Tasks, Activity and Settings take the whole width.
The iPad's sidebar beside the stage, Apple Pencil placement and foldable layouts have no Android counterpart here.

## Card notifications

While Infinitary is in the background, a new card raises a notification, and so does an author's answer to a reply the captain left under a card; a tap opens Infinitary on Home at that card, or on Home alone when the card has left the stack.
The title is what the card asks (Ready to merge, Merges on its own, Reply, Decision, Attention or Note) and the body is the card's name and, for a reply, the author's answer, as the Mac's own notification words them (`docs/phone-push.md`, "What is sealed").
A view of another computer reads no task record, so the title carries no project, as on the iPhone.

The iPhone is woken by Apple through Infinitary's relay, which Android has no part in: the relay holds Apple's push key, and a push for Android would need a key of Google's that would pass through us.
So the app keeps its connection while it is in the background (`NoticeService`, a foreground service whose standing notification names the computer and whether it is in reach, at the lowest importance) and raises the notifications itself from the cards the computer sends.
The computer pushes nothing for it, seals nothing and posts nothing to the relay, so nothing of the person's work reaches a service of ours.
The cost is that Android shows that standing notification, and that a phone that stops the service, or whose maker ends background work, hears nothing until Infinitary is opened; there is no wake to fall back on.

`CardWatch` (`net/CardNews.kt`) holds the computer's rules for what is news (`CardNotifier`, `src/core/notifications.ts`): the first snapshot only seeds, a card is news when it reaches the stage, a reply is news when its author answers, and a body update, an ended card and a card the captain already saw are not.
It also names the cards whose notification has nothing left to say, which are withdrawn: the card was answered or closed anywhere, left the stage, or was seen.
No notification is raised while Infinitary is on screen, where Home shows each card itself, and the ones waiting are cleared when it returns to the front.
Android 13 and later ask for permission once after joining, as the iPhone asks; Settings says whether notifications are on and opens Android's own page for them when they are off.
`Connection` shares the one session between the screens and the service, so the app never holds two connections to its computer.

## The widget and the shortcuts

The app offers the iPhone's Home Screen widget and its three Shortcuts actions, as Android's own pieces (`docs/ios.md`, "The Home Screen widget" and "Shortcuts"; `android/.../glance/`).

The widget (`GlanceWidget`) draws a record the app keeps and holds no connection, so every tap opens the app.
The record (`Glance`, in `GlanceStore`'s own private storage on this phone, never backed up) holds what Home already shows: the computer shown by pin and name, when its facts were true, the waiting and working totals of every project on it, how many cards of the open stack still wait, up to four of those cards in Home's order and up to three working tasks, most recently written first.
A task resting on others or put off by the captain's word is not working, and a card the first mate ended or the captain minimized is not waiting, as on the iPhone.
The connection writes it (`GlanceWriter`) once the cards and the board are both read and each time what it holds or the computer's reach changes, stamped with the last time the computer was heard, and once more when the app goes to the background; the sample writes nothing.
Leaving or forgetting the computer shown, and a computer removing the phone, write a record that names no computer, and the widget then says to open Infinitary and join one.
Android draws the widget again on each write and about every 30 minutes on its own; it wears the phone's Theme, with Device following the device.
It has the iPhone's three sizes by the room the launcher gives it: small is one tap target, the first waiting card or Home; medium lists two waiting cards, or the working tasks when none waits; large lists three cards, the working tasks and the message box, which only opens Home ready to type.
With no card waiting it shows the first mate still, with an ember dot for each working task, up to six.
Taps open `infinitary://open/card/<id>?computer=<pin>`, `.../task/<id>?computer=<pin>`, `.../message` and `.../home` (`GlanceLink`), which carry ids only; a card or task link shows its computer first, a link to a computer the phone no longer keeps ends at Home, and a task that is not on the board once it is read ends there too.
Unlike the iPhone's, its titles show on a locked phone's launcher, since a widget has no per-view privacy mark.

The three actions are the launcher's long-press shortcuts (`ShortcutActivity`, `res/xml/shortcuts.xml`), each a small dialog over what the person was doing; none answers a card, merges or changes work.
- Message your first mate takes words and sends them once over the phone's own connection, waiting up to 15 seconds for the computer to be in reach (`Shortcut.send`).
  It says Sent only after the computer accepted; while the computer stays out of reach it says nothing was sent; when the answer is lost after the words left, or comes after the limit, it says the message may not have arrived and to check before sending again.
  It never queues or retries.
- Check what's waiting tries the computer for up to 8 seconds until the cards and the board are read and no catch-up is under way, writes the record from those facts and says how many tasks wait and work and names the waiting cards, counting the rest; otherwise it says from the record that the computer is out of reach and when its facts were true.
- Open a waiting card opens Infinitary on the first waiting card in the record, or on one picked from the record's cards when several wait; with none waiting it opens Home and says so.

With no computer joined each says to open Infinitary and join one.
The words are the catalog's `phoneWidget*` and `phoneShortcut*` messages.
Android has no counterpart of the iPhone's push slot, which the computer's pushes write while the app is closed; the record is written only while the app's connection is held, so a widget on a phone whose maker has stopped the background service shows the time its facts were true.
Siri and Spotlight phrases have no Android counterpart here, and the shortcuts are not offered to Google Assistant.
`GlanceTest` holds the record's rules, the links and the kept form, `GlanceWidgetTest` inflates each size from a record, and `ShortcutTest` holds what each action says and sends.

## How it joins

The computer's list of systems has no Android (`deviceSystemSchema` in `src/shared/devices.ts`), so the app says it is an iPhone: it pairs and says hello with `system: "ios"` as a view.
The computer needs no change, and its Devices list shows the phone as an iPhone.
The app keeps a P-256 key in the Android Keystore, presents it as a self-signed client certificate, and trusts the computer only by the key pin the join link names, over TLS 1.3 alone, as `docs/connection.md` describes.
Frames longer than one message arrive in parts and are joined as `src/core/connection/frameParts.ts` sends them.

## Joining by its address

The join screen's "Join by its address" row opens a sheet that does what the iPhone's does (`ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/SSHJoin.swift`): the person types `account@computer` and an optional port, or taps a computer listed under "On this network", and the phone signs in over Remote Login (SSH) to ask the computer for a join link.
The link is never shown.
The phone joins with it at once, with the typed address first, then any Tailscale address (100.64.0.0/10), then the rest (`PhoneAddresses.preferred`), so a phone and a computer on the same Tailscale network join by the computer's Tailscale address as well as on one Wi-Fi.

- The first time it meets a computer, it shows that computer's SHA256 fingerprint and joins only if the person trusts it.
  It keeps the key by `host:port` in the app's saved settings (`TrustedHomes`, `Saved.kt`), so the same computer typed with another account is the same computer.
- A key that differs from the kept one is refused before anything is sent (`HostCheck`).
- The phone signs in with its own P-256 SSH key in the Android Keystore (`PhoneSshKey.kt`), apart from the key it uses for TLS; the private key never leaves the Keystore.
  When the computer does not know the key yet, the sheet asks for the account's password once, sends it only to let that key in, and keeps none of it, or offers to copy the key's line for `authorized_keys`.
- The list under "On this network" comes from the network's `_ssh._tcp` announcements (`NearbyComputers`); "Look at every address on this network" also tries each address of the phone's private /24 for an answering sign-in, after the person agrees.
- The words of the sheet are the catalog's `phoneAddress*` and `phoneSshJoin*`.
  The command the phone runs on the computer, and its answers, are generated from `src/shared/phoneLink.ts` into `PhoneSshCommand.generated.kt` by `scripts/generate-phone-contract.ts`, so the Swift and Kotlin sides cannot drift.
- The SSH library is ConnectBot's `sshlib` (`org.connectbot:sshlib`), chosen because its `SignatureProxy` lets the Keystore sign the sign-in.

## Reconnecting and catching up

The connection (`Session`) is the iPhone's rules in smaller form (docs/ios.md, "Reading and returning"); the two differ where the notes below say so.
- **Reach.**
  The top bar and Settings' computer page say Live, Reaching your computer… or Out of reach.
  A computer that was in reach and is lost reads Reaching while the phone redials one second later every time; one never reached backs off 1, 2, 4 s and so on up to 15 (`redialWait`).
  The iPhone keeps saying Live for a quiet moment first; Android does not.
- **A dead path.**
  The connection pings every 10 s, so a path that died without a close fails within about 20 s and is redialed.
  Bringing the app to the front, or a new network (`ConnectivityManager`), ends a wait between dials, and a kept connection that does not answer a small read within 5 s is cut and redialed (`Session.look`).
- **Catching up.**
  Android asks for no replay: each welcome reads the cards, the first mate's state, the task board and Activity again, and the lists keep what they showed until each read lands, so a card, task or feed line missed while away appears with no duplicate.
  While that read runs after a return, the reach line says "Catching up on what was missed"; the iPhone's replay and its second wording ("reading everything again") are not built.
- **Changes are sent once.**
  A change is refused while the computer is not Live.
  A frame the closed connection refused fails at once as not sent.
  A change whose connection drops after it left reads "Could not confirm the change.
  Check your computer before sending it again." and is never queued or sent again.
- **A held steer.**
  A steer clears its box at the tap and stands at the end of the Crewmate tab's transcript marked Sending… until the transcript holds more of the captain's messages than it showed at the tap (`HeldSteer`), or 15 s pass.
  A refusal brings the words back to the box; an unconfirmed one does not, so it cannot be sent twice.
  A reply under a card shows no Sending… yet; a message to the first mate stands in the last turn marked Sending… ("The message box").

## One design system, read at build time

The build copies nothing by hand, so the Android app cannot drift from the iPhone's words and look.
Gradle tasks in `android/app/build.gradle.kts` read, at every build:

- the catalog's words for the keys `android/app/strings.txt` lists, from `src/shared/i18n/messages/`, into each language's `strings.xml`;
- the colors, spacing and radii from the design skill's tokens into `DesignTokens.kt`;
- the Space Grotesk and JetBrains Mono fonts and the iPhone's app icon;
- the iPhone's card runtime, `CardHost.generated.js`, with its fonts.

A card's body is drawn by that same card runtime inside a WebView, the way the iPhone draws it, with a bridge that answers its messages.
The catalog names values as `{name}`, so the app fills them by name rather than with Android's `%s`.

## Its tests

JVM unit tests under `android/app/src/test/` run on Robolectric, with no emulator, and cover joining (the link's rules and the frames the computer sends in parts), Home's cards and what a choice carries, the rules for when a change may go, a task's record bar, Stop and Steer, Drop task's question and the channels they send on, the Crewmate tab's lines, the Now panel's grouping, what Settings keeps (the computers, the one shown, the Theme and the person's own color themes), the computer's welcome features and update (`HomeFeaturesTest`), the color themes (`AppearanceTest`), the Settings pages' reads and changes (`SettingsPagesTest`), the Google sign-in's loopback return (`SignInReturnTest`) and the kept list's rules (`KeptMacsTest`), and which cards are news for a notification, in what words and where a tap goes (`CardNewsTest`), and the widget's record, sizes and links and the shortcuts' words and sends (`GlanceTest`, `GlanceWidgetTest`, `ShortcutTest`).
The screens read their rules from those functions (`openStack`, `changeRefusal`, `answersWith`, `TaskControls`, `TaskCalls`), so a test that breaks is a behavior that changed.
Run them with `./gradlew testDebugUnitTest` from `android/`.
`.github/workflows/android.yml` builds the app and runs them on each pushed task branch and pull request that touches `android/` or a file its build reads; nothing else waits on it.

## Building and trying it

Build it with a JDK 17 and the Android SDK named in `android/local.properties`: `./gradlew assembleDebug` from `android/`.
To try it against a disposable home, start `tests/helpers/phoneSecondHomeProcess.ts`, ask its control address for a link with `POST /link`, forward the link's port into the emulator with `adb reverse`, and open the link in the app.
To try joining by address, also `POST /ssh-start` on that control address for a throwaway sshd with a password it never takes, `adb reverse` its port as well, type `<account>@127.0.0.1` and that port, then `POST /ssh-authorize` with the key line the sheet shows (the way `PhoneJourney+Address.swift` does on the iPhone) and press Try again.
Run the emulator and the home through `e2e-lock`.
The tests cover the address rules, the fingerprints (`HostKeyTest`, from real `ssh-keygen` output), the Keystore key's line and signature, the nearby list's merging and the Tailscale-first order of addresses; the sheet itself is tried on the emulator.
