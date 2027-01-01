# The Chrome screen-scale probe

`src/main/host/chrome/chromeEngine.scale.integration.test.ts` is a probe: it starts the installed Google Chrome through a stand-in launcher that forces its screen to 2, 1.5 and 1 pixels to the point.
It holds a rounded pop-up with a frame from another site and an ordinary page's pictures, against the same local site and connection guard as its siblings.
It is skipped where Chrome is not installed and on Windows, and its budget is 20 s per case, since each case starts its own Chrome (about 2 s each).
