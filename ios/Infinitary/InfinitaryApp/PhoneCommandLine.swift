import InfinitaryKit
import SwiftUI

/// A line to run in a computer's terminal, drawn as a card's text to take out is: in a box, wrapping beside a small Copy
/// in its top corner, which reads Copied for a moment (`docs/card-authoring.md`, "Text to take out").
struct PhoneCommandLine: View {
    let command: String
    let tag: String
    let copyTag: String
    @State private var copied = false

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Text(command).font(PhoneFont.data).foregroundStyle(PhoneTheme.text)
                .textSelection(.enabled).environment(\.layoutDirection, .leftToRight)
                .accessibilityIdentifier(tag)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, PhoneTheme.space3)
            Button { UIPasteboard.general.string = command; copied = true } label: {
                // Room for the longer word, so the line beside it never wraps again as the word changes.
                ZStack {
                    Text(PhoneMessages.cardNoteCopy()).hidden()
                    Text(PhoneMessages.cardNoteCopied()).hidden()
                    Text(copied ? PhoneMessages.cardNoteCopied() : PhoneMessages.cardNoteCopy())
                }
                .font(PhoneFont.caption).foregroundStyle(copied ? PhoneTheme.ok : PhoneTheme.secondary)
                .padding(.horizontal, PhoneTheme.space2).padding(.vertical, 2)
                .background(PhoneTheme.raised, in: shape).overlay { shape.strokeBorder(PhoneTheme.line) }
                .padding(.horizontal, PhoneTheme.space2).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).accessibilityIdentifier(copyTag)
        }
        .padding(.leading, PhoneTheme.space3)
        .background(PhoneTheme.panel, in: shape).overlay { shape.strokeBorder(PhoneTheme.line) }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
        }
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: PhoneTheme.controlRadius, style: .continuous) }
}
