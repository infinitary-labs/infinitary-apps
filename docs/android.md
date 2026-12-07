# The Android experiment

`android/` holds an unsupported Android app that joins a computer the way the iPhone reader does.
It is a Kotlin and Jetpack Compose project built with Gradle, kept beside `ios/` and outside every release.
Only its own CI job builds and tests it ("Its tests"); no journey or release does, and the docs site does not name it.

## What it does

The app joins a computer as a phone and shows how far it reaches that computer.
It carries only that base; the iPhone's other screens, Home's cards among them, are not built yet.

- **Join** scans the code under A phone in Devices with Google's code scanner, or takes the pasted link, and opens `infinitary://join` links handed to it.
  The scanner's screen lives in a module Play services downloads, so the manifest asks for it at install (`com.google.mlkit.vision.DEPENDENCIES`) and the first scan does not wait on that download.
  A scan hands the app the link as the computer wrote it, with each address percent-encoded; `JoinLinkTest` holds that form.
  A link that is damaged, one this phone may not use, a computer that is out of reach and one that answers with another key each say so in the catalog's words.
- **Home** names the computer and says whether it is Live, Reaching it or Out of reach.
- **Appearance** follows the phone's own Device, Dark or Light setting, or a built-in color theme kept on this phone alone.
  The phone has no settings screen yet, so a theme is chosen through `Appearance` in code and kept in `Saved`.

## How it joins

The computer's list of systems has no Android (`deviceSystemSchema` in `src/shared/devices.ts`), so the app says it is an iPhone: it pairs and says hello with `system: "ios"` as a view.
The computer needs no change, and its Devices list shows the phone as an iPhone.
`PresentsAsIosTest` holds both frames.
The app keeps a P-256 key in the Android Keystore, presents it as a self-signed client certificate, and trusts the computer only by the key pin the join link names, over TLS 1.3 alone, as `docs/connection.md` describes.
Frames longer than one message arrive in parts and are joined as `src/core/connection/frameParts.ts` sends them.
A link lists the computer's addresses; the app tries a Tailscale address (100.64.0.0/10) first, then the rest in the link's order, so a phone and a computer on one Tailscale network meet there before any other route.

## Reconnecting

The connection (`Session`) is a smaller form of the iPhone's rules (`docs/ios.md`, "Reading and returning").

- **Reach.**
  The top bar says Live, Reaching your computer… or Out of reach.
  A computer that was in reach and is lost reads Reaching while the phone redials one second later every time; one never reached backs off 1, 2, 4 s and so on up to 15 (`redialWait`).
- **A dead path.**
  The connection pings every 10 s, so a path that died without a close fails within about 20 s and is redialed.
  Bringing the app to the front ends a wait between dials, and a kept connection that does not answer a small read within 5 s is cut and redialed (`Session.look`).

## One design system, read at build time

The build copies nothing by hand, so the Android app cannot drift from the iPhone's words and look.
Gradle tasks in `android/app/build.gradle.kts` read, at every build:

- the catalog's words for the keys `android/app/strings.txt` lists, from `src/shared/i18n/messages/`, into each language's `strings.xml`;
- the colors, spacing and radii from the design skill's tokens into `DesignTokens.kt`;
- the Space Grotesk and JetBrains Mono fonts and the iPhone's app icon.

`scripts/generate-phone-theme.ts` also writes `BuiltInThemes.generated.kt` from `src/shared/colorThemes.ts`.

## Its tests

JVM unit tests under `android/app/src/test/` run on Robolectric, with no emulator.
They cover joining (the link's rules and the frames the computer sends in parts), what the phone presents itself as, when it dials again, what the phone keeps between launches and the color themes.
Run them with `./gradlew testDebugUnitTest` from `android/`.
`.github/workflows/android.yml` builds the app and runs them on each pushed task branch and pull request that touches `android/` or a file its build reads; nothing else waits on it.

## Building and trying it

Build it with a JDK 17 and the Android SDK named in `android/local.properties`: `./gradlew assembleDebug` from `android/`.
To try it against a disposable home, start `tests/helpers/phoneSecondHomeProcess.ts`, ask its control address for a link with `POST /link`, forward the link's port into the emulator with `adb reverse`, and open the link in the app.
Run the emulator and the home through `e2e-lock`.
