import InfinitaryKit
import SwiftUI

/// Why a dimmed button does nothing now, in words beside it after a tap, where a computer's pointer reads them at rest.
private struct PhoneOffReason: ViewModifier {
    let words: String?
    @Binding var shown: Bool

    func body(content: Content) -> some View {
        // Above the button, its arrow pointing down: below, Critique's would cover the approval, and beside an arrow alone the words that still press.
        content.popover(isPresented: Binding { shown && words != nil } set: { if !$0 { shown = false } }, arrowEdge: .bottom) {
            if let words {
                Text(words).font(PhoneFont.callout).foregroundStyle(PhoneTheme.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("button-off-reason")
                    .padding(PhoneTheme.space4).frame(width: 280, alignment: .leading)
                    .background(Button(PhoneMessages.phoneCommonClose()) { shown = false }.keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true))
                    .presentationCompactAdaptation(.popover)
                    .presentationBackground(PhoneTheme.panel)
            }
        }
        // A button that works again and is later off once more never brings the words back by itself.
        .onChange(of: words) { _, words in if words == nil { shown = false } }
    }
}

extension View {
    /// Shows `words` beside this control while `shown`.
    func phoneOffReason(_ words: String?, shown: Binding<Bool>) -> some View { modifier(PhoneOffReason(words: words, shown: shown)) }
}
