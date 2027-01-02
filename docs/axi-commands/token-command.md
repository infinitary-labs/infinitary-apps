# The token command

`infinitary-browser-axi token [--field <name>]` (`src/core/axi/browserCommands.ts`) binds a freshly solved challenge token from the current page into host memory (`EphemeralTokens`,
`src/core/browser/ephemeralTokens.ts`) without exposing its value (`docs/secrets.md`,
"Passing a solved challenge token to a protected process").

- Without `--field`, it reads `cf-turnstile-response`.
- Eligible fields are hidden inputs (`<input type="hidden">`) and known challenge response fields (`cf-turnstile-response`,
  `g-recaptcha-response`,
  `h-captcha-response`);
  `type="password"` and visible typed inputs are refused.
- It returns an opaque `browser-token:<id>` handle valid for five minutes,
  notes the value in `HiddenValues` so later snapshots redact it,
  and lets `infinitary-secrets-axi inject` consume it once when launching the protected process.
