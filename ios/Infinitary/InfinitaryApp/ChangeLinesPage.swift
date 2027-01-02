import InfinitaryKit
import SwiftUI
import UIKit
@preconcurrency import WebKit

/// The page that draws one changed file's lines (`ChangeLines.generated.js`, CardRuntime/changeLines.ts; docs/ios.md,
/// "A change's lines"). Only the app's own scripts and faces load in it, its rules give it no network, and the one thing
/// it may ask is the next lines of the file this host opened: the card, the version and the file are named here.
@MainActor @Observable final class ChangeLinesHost: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    struct Opening: Equatable { let version: String; let file: PhoneChangedFile }

    /// The file whose page is on the screen, so the view waits for it rather than showing the last one's lines.
    private(set) var drawn: Opening?
    @ObservationIgnored private var opening: Opening?
    @ObservationIgnored private let cardID: String
    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private let assets: CardAssets
    @ObservationIgnored private var view: WKWebView?
    @ObservationIgnored private var look: [String: Any] = [:]
    @ObservationIgnored private var loading = false
    @ObservationIgnored private var loaded = false

    static let runtimeFiles = ["CardCatalog.generated.js", "ChangeLines.generated.js"]
    static let pageHTML = """
    <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src app-frame://runtime; style-src 'unsafe-inline'; font-src app-frame:; base-uri 'none'; form-action 'none'">
    <script src="app-frame://runtime/CardCatalog.generated.js"></script>
    <script src="app-frame://runtime/ChangeLines.generated.js"></script></head><body></body></html>
    """

    init(cardID: String, session: ReadOnlySession) {
        self.cardID = cardID; self.session = session
        assets = CardAssets(session: session, runtime: Self.runtimeFiles, cardFiles: false)
    }

    func makeView() -> WKWebView {
        if let view { return view }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(assets, forURLScheme: "app-frame")
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cardHost")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.allowsLinkPreview = false
        view.isOpaque = false; view.backgroundColor = .clear; view.scrollView.backgroundColor = .clear
        view.scrollView.pinchGestureRecognizer?.isEnabled = false
        view.accessibilityIdentifier = "change-lines"
        self.view = view
        load()
        return view
    }

    func open(_ opening: Opening) {
        guard opening != self.opening else { return }
        self.opening = opening
        drawn = nil
        show()
    }

    func draw(dark: Bool, colorTheme: PhoneDrawnTheme?, textScale: Double, titled: Bool) {
        let look: [String: Any] = ["theme": dark ? "dark" : "light", "textScale": textScale, "language": PhoneWords.language, "titled": titled,
                                   "colorTheme": (try? colorTheme?.frameValue.foundation) ?? NSNull()]
        guard !(look as NSDictionary).isEqual(to: self.look) else { return }
        self.look = look
        if loaded { run("window.phoneChange.look(look)", ["look": look]) }
    }

    func close() {
        assets.cancel()
        view?.configuration.userContentController.removeAllScriptMessageHandlers()
        view?.navigationDelegate = nil
        view?.stopLoading()
        view = nil
    }

    private func load() {
        loaded = false; loading = true; drawn = nil
        view?.loadHTMLString(Self.pageHTML, baseURL: nil)
    }

    private func show() {
        guard loaded, let opening else { return }
        let file = opening.file
        run("window.phoneChange.look(look); window.phoneChange.open(file)", ["look": look, "file": [
            "file": file.id, "path": file.path, "words": file.words, "lines": file.hasLines,
        ] as [String: Any]])
    }

    private func run(_ script: String, _ arguments: [String: Any]) {
        view?.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        // Lines asked of a file left meanwhile are nobody's to draw.
        guard message.frameInfo.isMainFrame, message.webView === view, let opening,
              let payload = try? PhoneJSON.read(message.body), payload["file"].numeric == Double(opening.file.id) else {
            // i18n-exempt: a refusal the page never shows
            replyHandler(nil, "Another file is open."); return
        }
        switch (payload["type"].text, payload["from"].numeric) {
        case ("opened", _): drawn = opening; replyHandler(true, nil)
        case ("lines", let from?):
            Task {
                do {
                    let lines = try await session.askText(.changeLines, [.string(cardID), .string(opening.version), .number(Double(opening.file.id)), .number(from)])
                    replyHandler(["json": lines], nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            }
        default: replyHandler(nil, PhoneMessages.phoneCardWebCannotDo())
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = true; show() }
    /// Only the page's own load: nothing in it can lead anywhere else.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let own = loading && navigationAction.targetFrame?.isMainFrame == true
        loading = false
        decisionHandler(own ? .allow : .cancel)
    }
    /// The phone takes back a page's memory while the app is away; the file opens again from its first lines.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }
}

struct ChangeLinesPage: UIViewRepresentable {
    let host: ChangeLinesHost
    /// Whether the view's title names the file, as it does where the lines push over the files.
    let titled: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.phoneColorTheme) private var colorTheme
    @Environment(\.dynamicTypeSize) private var typeSize
    func makeUIView(context: Context) -> WKWebView { look(); return host.makeView() }
    func updateUIView(_ view: WKWebView, context: Context) { look() }
    private func look() {
        let dark = scheme == .dark
        host.draw(dark: dark, colorTheme: PhoneDrawnTheme.shown(colorTheme, dark: dark), textScale: PhoneTextSize.linesScale(for: typeSize), titled: titled)
    }
}
