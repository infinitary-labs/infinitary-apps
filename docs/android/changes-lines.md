# A change's lines

The line count in a merge card's facts strip opens the change it counts,
as on the iPhone (`docs/ios.md`,
"A change's lines"):
its files,
then one file's added and deleted lines,
in the proof log's bottom sheet and for reading only (`CardChangeSheet`).
On a tablet the sheet is the same one column, since a bottom sheet keeps the log's width.
The sheet's title names the open file, so its page does not.
Back and **All files** go from a file's lines to the files,
and Back from the files to the card,
which keeps its picks and its words;
the card open in the sheet,
its version and its file are kept in the activity's saved state,
so turning the phone or a change to dark opens the same lines again.
The count is 48 dp high, and its press reaches native code as `change` with no name in it: native code opens the change of the card it drew.

One file's lines are drawn by `ChangeLinesView`, a WebView of its own with the iPhone's page (`ChangeLines.generated.js`).
Its policy names its two scripts and the message bridge by address and by hash,
the app answers every other request with no content (`PhoneCardPage.lines`),
and the one thing the page may ask for is the next lines of the file that is open.
TalkBack stops once at each line and reads it whole: its number, Added or Deleted when it is one, and its words.
`light-dark()` came with Chromium 123 and `ANDROID_WEBVIEW_TARGET` is 120,
so the Android build of the page rewrites each one into two variables the page sets with its theme (`scripts/phone-light-dark.ts`),
which draws the same color on every version.
`inherit` inside one draws nothing there, as in `light-dark()` itself (`NOTHING`),
and the build stops at a pair where only one color holds it.
