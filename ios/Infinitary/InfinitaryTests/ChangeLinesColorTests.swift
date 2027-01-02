import WebKit
import XCTest
@testable import Infinitary

/// INF-19804's approved plan shares the code colors of a change's lines with the computer's window, and its captain asked
/// to "make its color theming and styling etc match infinitary". WebKit to 26.5 tries a rule with an optional group at its
/// line's start, such as `(^[ \t]+)?//`, at the line's start alone, so a comment after code took the code's color. The
/// shipped page draws one such line in each language whose grammar has the rule.
@MainActor final class ChangeLinesColorTests: XCTestCase {
    private static let lines = [
        "a.ts": "a(); // aside", "a.tsx": "a(); // aside", "a.js": "a(); // aside", "a.jsx": "a(); // aside",
        "a.java": "int a = 1; // aside", "a.swift": "let a = 1 // aside", "a.m": "int a = 1; // aside", "a.scala": "val a = 1 // aside",
        "a.cs": "int a = 1; /// aside", "a.php": "<?php $a = 1; // aside", "a.sql": "select 1; -- aside", "a.rb": "a = 1 # aside",
        "a.lua": "a = 1 -- aside", "a.toml": "a = 1 # aside", "a.ini": "a = 1 ; aside", "a.html": "<script>a(); // aside</script>",
        "a.vue": "<script>a(); // aside</script>", "a.svelte": "<script>a(); // aside</script>",
    ]

    /// The app's own two scripts, and the one line each file holds.
    private final class Stand: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            guard let url = task.request.url, url.pathExtension == "js",
                  let file = Bundle.main.url(forResource: url.deletingPathExtension().lastPathComponent, withExtension: "js"),
                  let data = try? Data(contentsOf: file) else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
            task.didReceive(URLResponse(url: url, mimeType: "text/javascript", expectedContentLength: data.count, textEncodingName: "utf-8"))
            task.didReceive(data); task.didFinish()
        }
        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
            guard let asked = message.body as? [String: Any], asked["type"] as? String == "lines", let file = asked["file"] as? Int,
                  let line = try? JSONEncoder().encode(Self.sorted[file].value) else { replyHandler(["json": "true"], nil); return }
            replyHandler(["json": """
            {"state":"ready","next":null,"hunks":[{"before":1,"after":1,"lines":[{"kind":"added","text":\(String(decoding: line, as: UTF8.self))}]}]}
            """], nil)
        }
        static let sorted = ChangeLinesColorTests.lines.sorted { $0.key < $1.key }
    }

    func testACommentAfterCodeTakesTheCommentColor() async throws {
        let stand = Stand(), configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(stand, forURLScheme: "app-frame")
        configuration.userContentController.addScriptMessageHandler(stand, contentWorld: .page, name: "cardHost")
        let page = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 700), configuration: configuration)
        defer { configuration.userContentController.removeAllScriptMessageHandlers() }
        page.loadHTMLString(ChangeLinesHost.pageHTML, baseURL: nil)
        for (place, file) in Stand.sorted.enumerated() {
            let colors = try await page.callAsyncJavaScript(Self.read, arguments: ["file": ["file": place, "path": file.key, "words": [String](), "lines": true]],
                                                            contentWorld: .page) as? [String]
            XCTAssertEqual(colors?.first, colors?.last, "\(file.key): \(file.value)")
            XCTAssertEqual(colors?.count, 2, "\(file.key) was never colored")
        }
    }

    /// The color of the word in the comment once the line has its colors, and the theme's own for a comment.
    private static let read = """
    const until = async (found) => { for (let turn = 0; turn < 400; turn += 1) { const it = found(); if (it) return it; await new Promise((next) => setTimeout(next, 25)); } };
    if (!await until(() => window.phoneChange)) return [];
    window.phoneChange.look({ theme: "dark", textScale: 1, language: "en" });
    window.phoneChange.open(file);
    const word = await until(() => {
      const line = [...document.querySelectorAll(".change-page *")].map((each) => each.shadowRoot?.querySelector("[data-line]")).find(Boolean);
      const words = [...line?.querySelectorAll("span") ?? []].filter((each) => !each.children.length && each.textContent);
      return words.length > 1 && words.find((each) => each.textContent.includes("aside"));
    });
    if (!word) return [];
    const comment = document.body.appendChild(document.createElement("i"));
    comment.style.color = "var(--code-quiet)";
    return [getComputedStyle(word).color, getComputedStyle(comment).color];
    """
}
