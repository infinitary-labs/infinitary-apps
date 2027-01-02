# Store listings for a new language

Add the App Store listing (`packaging/app-store/listing/<locale>.md` and its entry in `packaging/app-store/app-review.config.json`) with the catalog folder.
`tests/app-store.test.ts` asks for a listing in every catalog language.
Until the landing page carries the language and the docs site has its pages folder,
the listing's Support and Marketing URLs link the English Get help and landing pages,
and the test names the language among those that do;
then they link its own.

Add the Chrome Web Store description under `packaging/chrome-web-store/listing/<tag>.md`, using the same tag as the app catalog.
The Store packaging test asks for a description in every catalog language.
