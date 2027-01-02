# The three rules of a phone's Settings pages that change

`tests/phone-settings-rules.bounded.test.ts` runs every order of a made-up page's events up to its bound through the real step (`settingsPageOf`), in memory.
It keeps a digest of each standing rather than its text, as `docs/test-cohorts/phone-sign-in-rules.md` says.
