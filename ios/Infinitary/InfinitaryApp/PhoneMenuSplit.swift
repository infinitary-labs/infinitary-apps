import InfinitaryKit
import SwiftUI
import UIKit

/// What a split button opens, as UIKit draws it.
@MainActor protocol PhoneSplitMenu {
    /// Everything the menu shows before it opens; a new value builds it again.
    var drawn: AnyHashable { get }
    /// How the rows stand when the menu opens above its button: UIKit's automatic order can turn them upside down there.
    var order: UIContextMenuConfiguration.ElementOrder { get }
    /// Builds the menu. Its rows reach the card through `latest`, the menu as the card last drew it.
    func built(_ latest: @escaping @MainActor () -> (any PhoneSplitMenu)?) -> UIMenu
}

/// A card's button with a menu, the Mac's `MenuSplit`: one pill whose border wraps the words and a chevron, parted by a
/// hairline. A tap on the words presses the button; the chevron, and a long press on the words, open the menu. A half that
/// is off is dimmed, and its tap only says why, as a long press on the words does beside a chevron that is off.
/// `PhoneReviewSplit` picks a model, `PhoneBuildSplit` settings for the builds an approval files, `PhoneAllowSplit` which yes.
struct PhoneMenuSplit: View {
    struct Chevron {
        let label: String
        /// What the menu holds now; nil where the label says it.
        let value: String?
        let identifier: String
        /// Why it opens nothing now.
        var off: String?
    }
    /// The keyboard's ⌥⌘ key that opens the menu, and the words the iPad's key list names it by.
    struct Chord {
        let words: String
        let key: KeyEquivalent
    }

    let words: Text
    let spoken: String
    /// How far the press reaches, a screen reader's value on the words' half.
    var reach: String?
    /// What follows the press, a screen reader's hint on the words' half.
    let follows: String?
    /// Why the button does nothing now, its chevron included.
    var off: String?
    let identifier: String
    let kind: PhoneChoiceStyle.Kind
    let armed: Bool
    let sending: Bool
    let chevron: Chevron
    let chord: Chord?
    let menu: any PhoneSplitMenu
    let press: @MainActor () -> Void
    @State private var pressed = false
    @State private var saysWhy = false
    @State private var chevronSaysWhy = false
    @State private var opener = PhoneMenuPress.Handle()
    @Environment(\.isEnabled) private var enabled

    /// The chevron's drawn half, inside a touch area of 44 points.
    private static let chevronWidth: CGFloat = 34
    private static let hairlineInset: CGFloat = 8

    private var chevronOff: String? { off ?? chevron.off }
    private var opens: (any PhoneSplitMenu)? { chevronOff == nil ? menu : nil }

    var body: some View {
        HStack(spacing: 0) {
            HStack(spacing: 6) {
                words
                if sending { ProgressView().controlSize(.mini) }
            }
            .padding(.leading, PhoneTheme.space4).padding(.trailing, PhoneTheme.space3).padding(.vertical, PhoneTheme.space2)
            Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold))
                .foregroundStyle(kind == .secondary ? PhoneTheme.secondary : PhoneChoiceFace.words(kind))
                .opacity(off == nil && chevron.off != nil ? 0.4 : 1)
                .frame(width: Self.chevronWidth).frame(maxHeight: .infinity)
                .overlay(alignment: .leading) {
                    Rectangle().fill(kind == .primary ? PhoneTheme.onAccent.opacity(0.35) : PhoneTheme.line)
                        .frame(width: 1).padding(.vertical, Self.hairlineInset)
                }
        }
        .fixedSize(horizontal: false, vertical: true)
        .modifier(PhoneChoiceFace(kind: kind, armed: armed, pressed: pressed, off: off != nil))
        .accessibilityHidden(true)
        .overlay {
            HStack(spacing: 0) {
                PhoneMenuPress(label: spoken, value: armed ? PhoneMessages.uiCallArmed() : sending ? PhoneMessages.phoneCommonSending() : reach,
                               hint: follows, identifier: identifier, off: off, menu: opens, press: off == nil ? press : { saysWhy = true },
                               held: chevron.off == nil ? nil : { chevronSaysWhy = true }) { pressed = $0 }
                    .phoneOffReason(off, shown: $saysWhy)
                PhoneMenuPress(label: chevron.label, value: chevron.value, identifier: chevron.identifier, off: chevronOff, menu: opens,
                               press: chevronOff == nil ? nil : { chevronSaysWhy = true }, handle: opener) { _ in }
                    .frame(width: 44)
                    .phoneOffReason(chevronOff, shown: $chevronSaysWhy)
            }
        }
        .background {
            if let chord, enabled {
                Button(chord.words) { opener.open() }
                    .keyboardShortcut(chord.key, modifiers: [.command, .option]).hidden()
            }
        }
    }
}

/// One half of a split button's touch area, over its drawing: a UIKit button, whose menu opens at once or, with a `press`,
/// on a long press, which then never presses. UIKit's own menu, since SwiftUI rebuilds an open one with the views around
/// it (`PhoneCardPagerButton`).
struct PhoneMenuPress: UIViewRepresentable {
    /// Opens the menu from the keyboard.
    @MainActor final class Handle {
        fileprivate weak var button: Button?
        func open() { button?.performPrimaryAction() }
    }

    let label: String
    let value: String?
    var hint: String?
    let identifier: String
    /// Why this half is off: a screen reader hears it in place of the value and the hint. The button stays enabled, so its
    /// press, which says why, is still reached.
    var off: String?
    /// Nil where no menu opens now.
    let menu: (any PhoneSplitMenu)?
    var press: (@MainActor () -> Void)?
    /// What a long press does where no menu opens; like the menu's, it never presses.
    var held: (@MainActor () -> Void)?
    var handle: Handle?
    let highlighted: @MainActor (Bool) -> Void

    func makeUIView(context: Context) -> Button { Button() }

    func updateUIView(_ button: Button, context: Context) {
        handle?.button = button
        button.isEnabled = context.environment.isEnabled
        button.accessibilityIdentifier = identifier
        button.accessibilityLabel = label
        button.accessibilityValue = off ?? value
        button.accessibilityHint = off == nil ? hint : nil
        button.press = press
        button.onHold = held
        button.holding.isEnabled = held != nil && button.isEnabled
        button.onHighlight = highlighted
        button.showsMenuAsPrimaryAction = press == nil
        button.show(menu)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView button: Button, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 44, height: 44))
    }

    final class Button: UIButton {
        var press: (@MainActor () -> Void)?
        var onHold: (@MainActor () -> Void)?
        /// Cancels the touch once it holds, so lifting the finger presses nothing.
        let holding = UILongPressGestureRecognizer()
        var onHighlight: @MainActor (Bool) -> Void = { _ in }
        private var latest: (any PhoneSplitMenu)?
        private var drawn: AnyHashable?

        init() {
            super.init(frame: .zero)
            isPointerInteractionEnabled = true
            addAction(UIAction { [weak self] _ in self?.press?() }, for: .primaryActionTriggered)
            holding.addTarget(self, action: #selector(holds))
            addGestureRecognizer(holding)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { nil }

        @objc func holds(_ gesture: UILongPressGestureRecognizer) {
            guard gesture.state == .began else { return }
            // Still drawn as pressed beside its reason, an approval that works would read as off.
            isHighlighted = false
            onHold?()
        }

        override var isHighlighted: Bool {
            didSet { if isHighlighted != oldValue { onHighlight(isHighlighted) } }
        }

        /// Sets a new menu only when what it draws changes, so a redraw around an open menu leaves it open.
        func show(_ next: (any PhoneSplitMenu)?) {
            latest = next
            guard let next else { drawn = nil; menu = nil; return }
            guard drawn != next.drawn else { return }
            drawn = next.drawn
            preferredMenuElementOrder = next.order
            menu = next.built { [weak self] in self?.latest }
        }
    }
}
