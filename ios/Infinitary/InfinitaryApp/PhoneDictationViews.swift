import InfinitaryKit
import SwiftUI

// The phone's microphone in a field (docs/ios.md, "Dictation that keeps listening"): the button that stands by while the
// keyboard is down, the row that stands in the field's place while it listens, and the line under the field. Each field
// draws these with its own shape; `PhoneDictation` holds all they show.

extension PhoneDictation {
    /// Listens for a field whose text is `text` now, with the phone's own sound.
    func listen(_ field: PhoneSpokenField, in text: String) {
        guard listening == nil else { return }
        dismissPhoneKeyboard()
        #if targetEnvironment(simulator)
        let sound: any PhoneCallAudio = PhoneCallStandInSound.asked ?? PhoneCallSound()
        #else
        let sound = PhoneCallSound()
        #endif
        start(field, caret: PhoneCaret.shared.last(in: text), audio: sound)
    }
}

/// Where the cursor stood as the keyboard last left a field. SwiftUI tells no field's cursor, and the microphone stands
/// only while no field has one.
@MainActor final class PhoneCaret {
    static let shared = PhoneCaret()
    private var left: (text: String, at: Int)?
    private init() {
        NotificationCenter.default.addObserver(forName: UITextView.textDidEndEditingNotification, object: nil, queue: .main) { note in
            nonisolated(unsafe) let note = note
            MainActor.assumeIsolated {
                guard let field = note.object as? UITextView else { return }
                PhoneCaret.shared.left = (field.text, NSMaxRange(field.selectedRange))
            }
        }
    }
    func last(in text: String) -> Int? { left.flatMap { $0.text == text ? $0.at : nil } }
}

/// Starts listening, in the send circle's place or just before it.
struct PhoneDictateButton: View {
    let session: ReadOnlySession
    let field: PhoneSpokenField
    let text: String
    /// The touch area the send control beside it keeps.
    var height: CGFloat = 44
    var trailing: CGFloat = 0
    /// Off on a card beside the shown one and on a side turned away, which the key never means.
    var keys = true
    var body: some View {
        Button { session.dictation.listen(field, in: text) } label: {
            Image(systemName: "mic").font(.system(size: 17, weight: .medium)).foregroundStyle(PhoneTheme.secondary)
                .frame(width: 44, height: height).padding(.trailing, trailing).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(PhoneMessages.phoneDictationStart()).accessibilityIdentifier("dictate")
        .background { if keys { PhoneDictationKey(dictation: session.dictation, field: field, text: text).frame(width: 0, height: 0) } }
    }
}

/// A field that listens: cancel, the person's voice, and the check; in a message box Send too, which sends the words once
/// they are in.
struct PhoneListeningRow: View {
    let dictation: PhoneDictation
    var send: (() -> Void)?
    var body: some View {
        HStack(spacing: 4) {
            Button { dictation.cancel() } label: {
                Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(PhoneTheme.secondary)
                    .frame(width: 32, height: 32).background(PhoneTheme.line, in: Circle())
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(PhoneMessages.phoneDictationCancel()).accessibilityIdentifier("dictation-cancel")
            PhoneDictationWave(dictation: dictation)
            Button { dictation.finish() } label: {
                Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(send == nil ? PhoneTheme.onAccent : PhoneTheme.accent)
                    .frame(width: 32, height: 32).background(send == nil ? PhoneTheme.accent : PhoneTheme.accentDim, in: Circle())
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(PhoneMessages.phoneDictationFinish()).accessibilityIdentifier("dictation-finish")
            if let send {
                Button(action: send) {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .semibold)).foregroundStyle(PhoneTheme.onAccent)
                        .frame(width: 32, height: 32).background(PhoneTheme.accent, in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(PhoneMessages.phoneCommonSend()).accessibilityIdentifier("dictation-send")
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 2).frame(minHeight: 44).frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain).accessibilityLabel(PhoneMessages.phoneDictationListening())
        .accessibilityIdentifier("dictation-row")
    }
}

/// The listening row of a card's reply or note. It stands over the card, outside what scrolls and turns: in its field's
/// place while that shows, and at the card's foot or under its bar once the field has scrolled past.
struct PhoneCardListening: View {
    let pane: PhoneCardPane
    private static let margin = PhoneTheme.space3
    @Environment(\.layoutDirection) private var direction
    var body: some View {
        if pane.shown, pane.session.dictation.listening?.card == pane.card.id {
            let foot = min(pane.paneHeight, pane.showsBack ? pane.backHeight : pane.surfaceHeight) - 44 - Self.margin
            let place = pane.spoken.tops[pane.showsBack] ?? foot
            let sides = pane.showsBack ? nil : pane.spoken.note
            let left = sides?.left ?? PhoneTheme.space4, right = sides?.right ?? PhoneTheme.space4
            PhoneListeningRow(dictation: pane.session.dictation)
                .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .phoneInput(lit: true)
                .padding(.leading, direction == .rightToLeft ? right : left)
                .padding(.trailing, direction == .rightToLeft ? left : right)
                .offset(y: max(pane.barHeight + PhoneTheme.space2, min(place, foot)))
        }
    }
}

/// Where a listening field's blank stands on each side of the card, in the pane. Only `PhoneCardListening` reads it, so
/// a scroll moves that row alone.
@MainActor @Observable final class PhoneSpokenTops {
    struct Sides: Equatable { var left: CGFloat, right: CGFloat }
    var tops: [Bool: CGFloat] = [:]
    /// A note's field is narrower than the card's, so its row takes the room it leaves on each side.
    var note: Sides?
}

/// Keeps a listening field's room in the card.
struct PhoneSpokenBlank: View {
    let spoken: PhoneSpokenTops
    let back: Bool
    var note = false
    var body: some View {
        Color.clear.frame(height: 44).frame(maxWidth: .infinity).accessibilityHidden(true)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(PhoneCardPane.paneSpace)).minY } action: { spoken.tops[back] = $0 }
            .onGeometryChange(for: PhoneSpokenTops.Sides?.self) { at in
                guard note, let pane = at.bounds(of: .named(PhoneCardPane.paneSpace)) else { return nil }
                return .init(left: -pane.minX, right: pane.maxX - at.size.width)
            } action: { if note { spoken.note = $0 } }
            .onDisappear { spoken.tops[back] = nil; if note { spoken.note = nil } }
    }
}

/// The person's voice as a call draws it; level bars under reduced motion.
private struct PhoneDictationWave: View {
    let dictation: PhoneDictation
    @State private var drawn = PhoneDrawnLevel()
    @Environment(\.accessibilityReduceMotion) private var still
    var body: some View {
        TimelineView(.animation(paused: still)) { clock in
            let now = still ? 0 : clock.date.timeIntervalSinceReferenceDate * 1000
            let level = still ? 0 : drawn.step(dictation.level)
            Canvas { context, size in PhoneVoiceBars.draw(context, size, now, level) }
        }
        .frame(height: 24).frame(maxWidth: .infinity)
        .accessibilityElement().accessibilityLabel(PhoneMessages.phoneDictationListening()).accessibilityIdentifier("dictation-level")
    }
}

/// What stands under a field about its speech: why the microphone did not open or stopped, what the computer could not
/// write with what to do about it, or that words are still on their way.
struct PhoneDictationLines: View {
    let session: ReadOnlySession
    let field: PhoneSpokenField
    @Environment(\.openURL) private var openURL
    private var dictation: PhoneDictation { session.dictation }

    var body: some View {
        if let refusal = dictation.refusal(field) {
            HStack(spacing: PhoneTheme.space2) {
                line(words(refusal), id: "dictation-problem")
                Button(PhoneMessages.phoneCommonTryAgain()) { dictation.tryAgain(field) }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("dictation-again")
                Button(PhoneMessages.phoneDictationLeaveOut()) { dictation.leaveOut(field) }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("dictation-leave-out")
            }
        } else if let notice = dictation.notices[field] {
            HStack(spacing: PhoneTheme.space2) {
                line(words(notice), id: "dictation-notice")
                if notice == .microphoneOff {
                    Button(PhoneMessages.phoneCallOpenSettings()) { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                        .buttonStyle(PhoneChoiceStyle(.secondary)).fixedSize().accessibilityIdentifier("dictation-settings")
                }
                Button { dictation.dismiss(field) } label: {
                    Image(systemName: "xmark").font(PhoneFont.callout).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(PhoneTheme.muted)
                    .accessibilityLabel(PhoneMessages.phoneNoticeDismiss()).accessibilityIdentifier("dictation-dismiss")
            }
        } else if let words = progress { line(words, id: "dictation-progress") }
    }

    private func line(_ words: String, id: String) -> some View {
        Text(words).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier(id)
    }

    private var progress: String? {
        guard dictation.waits(field) else { return nil }
        if !session.takesSpeech { return PhoneMessages.phoneDictationWaiting(computer: session.mac.name) }
        if let fraction = dictation.view.fraction {
            return PhoneMessages.phoneDictationDownloading(computer: session.mac.name, percent: "\(Int(fraction * 100))")
        }
        return dictation.listening == field ? nil : PhoneMessages.phoneDictationWriting()
    }
    private func words(_ notice: PhoneDictation.Notice) -> String {
        switch notice {
        case .microphoneOff: PhoneMessages.phoneCallMicrophoneOff()
        case .notOpened: PhoneMessages.phoneDictationNotOpened()
        case .limit: PhoneMessages.shellVoiceLimitReached(minutes: "\(PhoneRecordingPieces.limitMinutes)")
        }
    }
    private func words(_ refusal: PhoneDictationAnswer.Failure) -> String {
        let computer = session.mac.name
        return switch refusal {
        case .graphicsMemory: PhoneMessages.phoneDictationGraphicsMemory(computer: computer)
        case .graphicsUnsupported: PhoneMessages.phoneDictationGraphicsUnsupported(computer: computer)
        case .off: PhoneMessages.phoneDictationOff(computer: computer)
        case .unable: PhoneMessages.phoneDictationUnable(computer: computer)
        case .download: PhoneMessages.phoneDictationDownloadFailed(computer: computer)
        case .failed: PhoneMessages.phoneDictationFailed(computer: computer)
        }
    }
}

/// Holds a field open for spoken words while its view keeps the text.
private struct PhoneSpokenPlace: ViewModifier {
    let dictation: PhoneDictation
    let field: PhoneSpokenField
    let place: PhoneDictation.Place
    @State private var hold: Int?
    func body(content: Content) -> some View {
        content
            .onAppear { hold = dictation.opens(field, place) }
            .onChange(of: field) { old, now in
                if let hold { dictation.closes(old, hold) }
                hold = dictation.opens(now, place)
            }
            .onDisappear { if let hold { dictation.closes(field, hold) }; hold = nil }
    }
}

extension View {
    func takesSpeech(_ dictation: PhoneDictation, _ field: PhoneSpokenField, text: Binding<String>, send: (@MainActor () -> Void)? = nil) -> some View {
        modifier(PhoneSpokenPlace(dictation: dictation, field: field,
                                  place: .init(read: { text.wrappedValue }, write: { text.wrappedValue = $0 }, send: send)))
    }
}

/// What the microphone needs of the whole workspace: its keys, one owner of the sound at a time, a screen that stays on,
/// and the endings that keep what was heard: another card, a field out of sight, another computer's workspace in this
/// one's place, leaving the app and locking it.
struct PhoneDictationInWorkspace: ViewModifier {
    let dictation: PhoneDictation
    let context: PhoneMessageContext
    /// What waits out of sight now: Home whole, its message box alone, and the panel beside them.
    var hidden = Hidden()
    struct Hidden: Equatable { var home = false, box = false, panel = false }
    func body(content: Content) -> some View {
        content
            .background { PhoneDictationKeys(dictation: dictation, listens: dictation.listening != nil).frame(width: 0, height: 0) }
            .onChange(of: context.cardInFront) { _, card in dictation.shows(card: card) }
            .onChange(of: hidden) { _, hidden in dictation.hides(home: hidden.home, box: hidden.box, panel: hidden.panel) }
            .onChange(of: dictation.listening == .message, initial: true) { _, listens in context.messageListens = listens }
            .onAppear {
                _ = PhoneCaret.shared
                dictation.owns = { on in await PhoneCaptures.shared.dictates(on) }
                PhoneCaptures.shared.asleep = { [weak dictation] in dictation?.finish() }
            }
            .onDisappear { dictation.finish() }
    }
}

/// Option-Command-D listens for the field whose microphone shows, the one over the others where several do, and puts the
/// words in once it listens; Escape then cancels. They are UIKit key commands for the reasons `PhoneCallKeys` gives.
struct PhoneDictationKeys: UIViewRepresentable {
    let dictation: PhoneDictation
    let listens: Bool
    func makeUIView(context: Context) -> Anchor { Anchor() }
    func updateUIView(_ anchor: Anchor, context: Context) { anchor.dictation = dictation; anchor.offer(listens: listens) }

    final class Anchor: UIView {
        fileprivate static weak var shown: Anchor?
        weak var dictation: PhoneDictation?
        private weak var owner: UIViewController?
        private var commands: [UIKeyCommand] = []

        private static func command(_ title: String, _ input: String, _ flags: UIKeyModifierFlags) -> UIKeyCommand {
            let command = UIKeyCommand(title: title, action: #selector(UIApplication.infinitaryDictation(_:)), input: input, modifierFlags: flags)
            if #available(iOS 26, *) { command.repeatBehavior = .nonRepeatable }
            command.wantsPriorityOverSystemBehavior = true
            return command
        }
        func offer(listens: Bool) {
            let now = [Self.command(listens ? PhoneMessages.phoneDictationFinish() : PhoneMessages.phoneDictationStart(), "d", [.command, .alternate])]
                + (listens ? [Self.command(PhoneMessages.phoneDictationCancel(), UIKeyCommand.inputEscape, [])] : [])
            guard now.map(\.title) != commands.map(\.title) else { return }
            if let owner { commands.forEach(owner.removeKeyCommand); now.forEach(owner.addKeyCommand) }
            commands = now
        }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if let owner { commands.forEach(owner.removeKeyCommand) }
            owner = window?.rootViewController
            if let owner { commands.forEach(owner.addKeyCommand) }
            if window != nil { Self.shown = self } else if Self.shown === self { Self.shown = nil }
        }
        fileprivate func press(_ command: UIKeyCommand) {
            guard let dictation else { return }
            if command.input == UIKeyCommand.inputEscape { dictation.cancel() }
            else if dictation.listening != nil { dictation.finish() }
            else { PhoneDictationKey.Anchor.top?.press() }
        }
    }
}

extension UIApplication {
    /// The responder chain's end, as for a call's commands (`infinitaryCall`).
    @objc fileprivate func infinitaryDictation(_ command: UIKeyCommand) { PhoneDictationKeys.Anchor.shown?.press(command) }
}

/// Marks a microphone on screen, for the key to find.
struct PhoneDictationKey: UIViewRepresentable {
    let dictation: PhoneDictation
    let field: PhoneSpokenField
    let text: String
    func makeUIView(context: Context) -> Anchor { Anchor() }
    func updateUIView(_ anchor: Anchor, context: Context) { anchor.listen = { dictation.listen(field, in: text) }; anchor.rank = field.rank }

    final class Anchor: UIView {
        private static let all = NSHashTable<Anchor>.weakObjects()
        /// A record's box covers the card, a note's comment stands in it, and the message box is under both.
        static var top: Anchor? { all.allObjects.filter { $0.uncovered && $0.drawn }.max { $0.rank < $1.rank } }
        var listen: (() -> Void)?
        var rank = 0
        func press() { listen?() }
        /// No sheet or screen stands over the one that holds this microphone.
        private var uncovered: Bool {
            guard var front = window?.rootViewController else { return false }
            while let over = front.presentedViewController { front = over }
            return isDescendant(of: front.view)
        }
        /// A box that waits under a maximized card or behind another tab is drawn hidden.
        private var drawn: Bool { sequence(first: self as UIView, next: \.superview).allSatisfy { !$0.isHidden && $0.alpha > 0.01 } }
        override func didMoveToWindow() { super.didMoveToWindow(); if window != nil { Self.all.add(self) } else { Self.all.remove(self) } }
    }
}

extension PhoneSpokenField {
    var rank: Int {
        switch self { case .message: 1; case .reply: 2; case .note: 3; case .steer: 4 }
    }
}
