// The page's first script. In the desktop window Electron's preload has
// already given the page its API; in a browser (docs/web-view.md) the page
// reaches the computer that served it through a socket first.
async function start(): Promise<void> {
  if (!window.infinitary) {
    const { installWebBridge } = await import("./webView/webBridge");
    if (!(await installWebBridge())) return;
  }
  await import("./main");
}
void start();
