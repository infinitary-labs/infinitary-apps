# Chromium's languages on Linux and Windows

The Linux and Windows packages keep Chromium's own words, its `locales/*.pak` files, only for the catalog's languages.
`electronLanguages` in `electron-builder.yml` names them by Chromium's locale names (`en-US` for `en`,
`zh-CN` for `zh-Hans`,
`zh-TW` for `zh-Hant`) for both systems,
while `mac.electronLanguages` takes its place on a Mac,
and `tests/release-contract.linux.test.ts` holds the list to the catalog,
as `tests/release-contract.test.ts` holds the Mac's (`docs/i18n.md`,
"The macOS language list").
The list also keeps `es-419`, since Chromium takes a Spanish computer outside Spain to Latin American Spanish, never to `es`.
Those words are Chromium's own, such as a form field's built-in warning; the app's own words come from the catalog whatever Chromium picked.
