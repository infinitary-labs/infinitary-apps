# Settings pages that change

A Settings page a person changes things on is drawn from the same described rows as the iPhone's, with the same rules, words and levels of yes (`docs/ios.md`, "Settings pages that change").
Models is the first of them, opened from the **Models** row on Intelligence (`docs/ios.md`, "Models from the phone").
The kit's `PhoneRowPages` runs the script, sends its requests and asks for the owner's yes, and `RowPageSheet.kt` draws every kind of row in the script's closed list.
The owner confirms with the fingerprint, face or screen lock (`BiometricPrompt`) where a row asks for it, and a phone with no screen lock is refused and told to set one.
The phone's Back and Escape go back a page, then close the sheet; Ctrl+[ goes back a page.
A scroll by TalkBack or another accessibility service moves the page alone, never the sheet (`sheetScroll` in `PhoneSheets.kt`, which Settings shares).
What is typed is held in memory alone, never in the window's saved state, so a turned phone keeps it, and a new theme, language or text size, which draws the app anew, drops it.
`PhoneRowPagesTest` holds what the app adds to the script, and the `settings-models` journey drives Models on a phone and the tablet.
