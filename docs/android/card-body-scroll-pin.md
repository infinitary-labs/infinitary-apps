# Card body stays at y = 0 inside itself

Android System WebView 139 and later shrinks a page's visible area by the on-screen keyboard and any part of the view below the window,
then pans the page to the focused box.
Inside a card, whose body is a full-height WebView inside the card's own scroller,
that second scroll moves the focused text box or button above the top of the screen and leaves the top of the card unreachable after the keyboard closes (#3867).

`CardBody.onScrollChanged` calls `scrollTo(l, 0)` whenever `t` is non-zero,
so only the card's own scroller (`RestsTypedBox`) moves the body to keep a focused field in view.
This matches the iPhone's `CardWebView`, which turns the web view's own scrolling and safe-area insets off.

The pin lives on `CardBody`, not `PressWebView`,
because `SharePreview` extends `PressWebView` and is meant to scroll inside itself.
Both Home's card page and `BrowserCardSheet` in `PhoneBrowserScreen` wire `CardBody.Events.focus` to `RestsTypedBox` while the keyboard is up.
`CardBody`'s other two callers (`CardDiagramCover` and `CardFactsStrip`) fill a cover whose frame handles pan and zoom internally or draw a read-only strip sized to its height.

`CardBodyHoldsStillTest` holds the invariant on the JVM with Robolectric.
