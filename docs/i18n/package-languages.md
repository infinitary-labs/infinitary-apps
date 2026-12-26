# Chromium's languages on Linux and Windows

The Linux and Windows packages keep Chromium's own words, its `locales/*.pak` files, only for the catalog's languages.
`linux.electronLanguages` in `electron-builder.linux.yml` and `win.electronLanguages` in `electron-builder.win.yml` name them by Chromium's locale names (`en-US` for `en`,
`zh-CN` for `zh-Hans`,
`zh-TW` for `zh-Hant`),
and `tests/release-contract.linux.test.ts` holds both lists to the catalog,
as it holds the Mac's (`docs/i18n.md`,
"The macOS language list").
Both lists also keep `es-419`, since Chromium takes a Spanish computer outside Spain to Latin American Spanish, never to `es`.
Those words are Chromium's own, such as a form field's built-in warning; the app's own words come from the catalog whatever Chromium picked.
