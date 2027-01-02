# The own Chrome tests' budgets

| File | Depends on | Budget |
| --- | --- | --- |
| `src/main/host/ownChrome/ownChrome.integration.test.ts` | Chrome for Testing, or Microsoft Edge with `INFINITARY_TEST_OWN_BROWSER=edge`, with the app's extension loaded from a folder, the relay Chrome starts as a Node child or the built app (`INFINITARY_TEST_OWN_CHROME_APP`), `openssl` for a local HTTPS site's certificate, and the registry on Windows; skipped unless `INFINITARY_TEST_OWN_CHROME` names the program (`installed-browser-policy.yml`) (a probe) | 60 s (Mac slowest case about 14 s, the rest 1 s to 5 s) |
| `tests/chrome-store-package.integration.test.ts` | Release ZIP and, when `INFINITARY_TEST_OWN_CHROME` is set, Chrome for Testing in a fresh profile. The worker check uses Playwright’s service worker event and does not join the relay. | 15 s for the live case (about 0.7 s on Mac), with separate launch and worker waits |
| `src/core/browser/ownBrowsers.bounded.test.ts` | the real record and task browsers over the stand-in host, for every order of four steps, and of three more after each of two yeses | 60 s |
| `src/main/host/ownChrome/ownChrome.test.ts` | a local socket and a stand-in extension | 5 s default |
| `src/main/host/ownChrome/registration.test.ts` | the relay's launcher, run by `/bin/sh` with a stand-in program (not on Windows) | 5 s default |
