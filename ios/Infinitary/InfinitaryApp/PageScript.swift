@preconcurrency import WebKit

/// Outside issue #1904: the app closed at launch on iOS 18.4 and later iOS 18 releases. WebKit's Swift
/// `callAsyncJavaScript` overloads moved from `/usr/lib/swift/libswiftWebKit.dylib` into WebKit itself in iOS 18.4, and
/// the SDK links an app whose minimum iOS is older to that library, which those releases no longer hold, so dyld ended
/// the app before it ran. These run WebKit's Objective-C method, which every iOS from 14 holds, so nothing links the
/// library; `scripts/phone-bundle-loads.ts` refuses a build that requires it again (docs/ios.md, "Libraries the bundle carries").
extension WKWebView {
    /// Runs `functionBody` with `arguments` in the page's own world of the main frame. The handler hears what WebKit's
    /// Swift overload gave: the error, or the value, a body that returns nothing giving a success that holds nil.
    func callInPage(_ functionBody: String, arguments: [String: Any],
                    completionHandler: (@MainActor @Sendable (Result<Any, Error>) -> Void)? = nil) {
        guard let completionHandler else {
            __callAsyncJavaScript(functionBody, arguments: arguments, inFrame: nil, in: .page, completionHandler: nil)
            return
        }
        __callAsyncJavaScript(functionBody, arguments: arguments, inFrame: nil, in: .page) { value, error in
            if let error { completionHandler(.failure(error)) }
            else if let value { completionHandler(.success(value)) }
            else { completionHandler(.success(Optional<Any>.none as Any)) }
        }
    }

    /// Runs `functionBody` with `arguments` in the page's own world of the main frame and answers its value.
    func callInPage(_ functionBody: String, arguments: [String: Any]) async throws -> Any? {
        try await __callAsyncJavaScript(functionBody, arguments: arguments, inFrame: nil, in: .page)
    }
}
