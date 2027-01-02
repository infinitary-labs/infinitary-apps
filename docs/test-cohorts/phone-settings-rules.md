# The three rules of a phone's Settings pages that change

`tests/phone-settings-rules.bounded.test.ts` runs every order of a made-up page's events up to its bound through the real step (`settingsPageOf`), in memory.
It keeps a digest of each standing rather than its text, as `docs/test-cohorts/phone-sign-in-rules.md` says.
It follows every order that starts at most two changes, in about 3 s and 1.4 GiB on a Mac, and has a budget of 20 s.
Three changes pass too, in about 35 s, and find nothing two do not: each rule is about one change beside at most one other.
