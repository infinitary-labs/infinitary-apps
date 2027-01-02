import InfinitaryKit
import SwiftUI

/// The card whose change is being read.
struct PhoneChangeOpening: Identifiable, Equatable {
    let cardID: String
    var id: String { cardID }
}

/// What the reader holds of a change: the files of the version it opened, which it stays on while the card moves on.
@MainActor @Observable final class PhoneChangeReading {
    enum State: Equatable {
        case reading, failed
        case unavailable(computer: String?)
        case ready(PhoneChangeFiles)
    }
    private(set) var state = State.reading
    @ObservationIgnored private let cardID: String
    @ObservationIgnored private let session: ReadOnlySession
    @ObservationIgnored private var asked = 0
    init(cardID: String, session: ReadOnlySession) { self.cardID = cardID; self.session = session }

    var files: PhoneChangeFiles? { if case .ready(let files) = state { files } else { nil } }

    /// Reads a version's files, the card's newest one without a name.
    func read(_ version: String? = nil) async {
        asked += 1
        let mine = asked
        state = .reading
        let answer = await answer(version)
        guard mine == asked else { return }
        switch answer {
        case .ready(let files): state = .ready(files)
        case .unavailable(let computer): state = .unavailable(computer: computer)
        case nil: state = .failed
        }
    }

    /// The card changed: asks only whether it has a newer version than the one being read.
    func lookForNewer() async {
        guard let version = files?.version else { return }
        let mine = asked
        if case .ready(let files)? = await answer(version), mine == asked { state = .ready(files) }
    }

    private func answer(_ version: String?) async -> PhoneChangeAnswer? {
        try? await PhoneChangeAnswer.read(session.askText(.changeFiles, [.string(cardID), version.map(PhoneJSON.string) ?? .null]))
    }
}

/// A card's change (docs/ios.md, "A change's lines"), the twin of the desktop's `ChangeReader`: its files, then one file's
/// added and deleted lines. It takes the log reader's sheet, and where there is room the files stay beside the lines.
struct CardChangeView: View {
    let cardID: String
    let session: ReadOnlySession
    @State private var reading: PhoneChangeReading
    @State private var lines: ChangeLinesHost
    /// The file opened, by its place in the change's list.
    @State private var opened: Int?
    @State private var generatedOpen = false
    @State private var width: CGFloat = 0
    @Environment(\.dismiss) private var dismiss

    /// The room the files and a file's lines need side by side.
    private static let wide: CGFloat = 680
    private static let listWidth: CGFloat = 280

    init(cardID: String, session: ReadOnlySession) {
        self.cardID = cardID; self.session = session
        _reading = State(initialValue: PhoneChangeReading(cardID: cardID, session: session))
        _lines = State(initialValue: ChangeLinesHost(cardID: cardID, session: session))
    }

    private var beside: Bool { width >= Self.wide }
    private var file: PhoneChangedFile? { opened.flatMap { at in reading.files?.all.first { $0.id == at } } }
    private var card: PhoneCard? { (session.cards + session.pastCards).first { $0.id == cardID } }

    var body: some View {
        NavigationStack(path: Binding(get: { beside ? [] : file.map { [$0.id] } ?? [] }, set: { opened = $0.last })) {
            Group {
                switch reading.state {
                case .reading: ProgressView(PhoneMessages.uiChangeReaderReading())
                case .failed: standing(PhoneMessages.uiChangeReaderUnreachable(), again: true)
                case .unavailable(let computer):
                    standing(computer.map { PhoneMessages.uiChangeReaderOutOfReach(computer: $0) } ?? PhoneMessages.uiChangeReaderUnreadable(), again: true)
                case .ready(let files) where files.count == 0: standing(PhoneMessages.uiChangeReaderNone(), again: false)
                case .ready(let files): beside ? AnyView(sideBySide(files)) : AnyView(list(files, at: nil))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .top, spacing: 0) { newer }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let files = reading.files { bar(PhoneMessages.uiChangeReaderFiles(count: files.count), PhoneLineCounts(files.all)) }
            }
            .background(PhoneTheme.panel)
            .phoneTitle(PhoneMessages.settleChangedFiles())
            .toolbar { done }
            .navigationDestination(for: Int.self) { at in
                if let file = reading.files?.all.first(where: { $0.id == at }) {
                    page(file).background(PhoneTheme.panel).phoneTitle(file.name).toolbar { done }
                        .safeAreaInset(edge: .top, spacing: 0) { newer }
                        .safeAreaInset(edge: .bottom, spacing: 0) { if file.hasLines { bar(nil, PhoneLineCounts([file])) } }
                }
            }
        }
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        // On an iPad the sheet takes the page's width, where the files stand beside the lines.
        .presentationSizing(.page)
        .task { await reading.read() }
        .onChange(of: card?.faceID) { Task { await reading.lookForNewer() } }
        .onDisappear { lines.close() }
    }

    private var done: some ToolbarContent {
        ToolbarItem(placement: .confirmationAction) {
            Button(PhoneMessages.phoneCommonDone()) { dismiss() }.keyboardShortcut(.cancelAction).accessibilityIdentifier("close-change")
        }
    }

    private func standing(_ words: String, again: Bool) -> some View {
        VStack(spacing: PhoneTheme.space3) {
            Text(words).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).multilineTextAlignment(.center)
                .accessibilityIdentifier("change-standing")
            if again {
                Button(PhoneMessages.uiChangeReaderTryAgain()) { Task { await reading.read() } }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("change-try-again")
            }
        }.padding(PhoneTheme.space4)
    }

    @ViewBuilder private var newer: some View {
        if let version = reading.files?.newer {
            HStack(spacing: PhoneTheme.space3) {
                Text(PhoneMessages.uiChangeReaderNewer()).font(PhoneFont.callout).frame(maxWidth: .infinity, alignment: .leading)
                Button(PhoneMessages.uiChangeReaderReadNewer()) {
                    opened = nil
                    Task { await reading.read(version) }
                }.buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("change-read-newer")
            }
            .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space2)
            .background(PhoneTheme.panel)
            .overlay(alignment: .bottom) { Rectangle().fill(PhoneTheme.line).frame(height: 1) }
        }
    }

    /// The log reader's bar: how much there is, under what it counts, so it never covers a line. The counts take a line of
    /// their own once the text is too large for both.
    private func bar(_ words: String?, _ counts: PhoneLineCounts) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PhoneTheme.space3) { size(words, counts) }
            VStack(spacing: 2) { size(words, counts) }
        }
        .font(PhoneFont.micro)
        .frame(maxWidth: .infinity).padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space2)
        .background(PhoneTheme.panel)
        .overlay(alignment: .top) { Rectangle().fill(PhoneTheme.line).frame(height: 1) }
        .accessibilityElement(children: .combine).accessibilityIdentifier("change-size")
    }

    @ViewBuilder private func size(_ words: String?, _ counts: PhoneLineCounts) -> some View {
        if let words { Text(words).foregroundStyle(PhoneTheme.secondary) }
        ChangeCounts(counts: counts)
    }

    private func sideBySide(_ files: PhoneChangeFiles) -> some View {
        let file = file ?? files.all[0]
        return HStack(spacing: 0) {
            list(files, at: file.id).frame(width: Self.listWidth)
            Rectangle().fill(PhoneTheme.line).frame(width: 1)
            page(file)
        }
    }

    private func list(_ files: PhoneChangeFiles, at shown: Int?) -> some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(files.written) { row($0, shown: $0.id == shown) }
                if !files.generated.isEmpty {
                    Button { generatedOpen.toggle() } label: {
                        ChangeRow(shown: false) {
                            HStack(spacing: PhoneTheme.space2) {
                                PhoneSymbol.rowChevron.rotationEffect(.degrees(generatedOpen ? 90 : 0)).foregroundStyle(PhoneTheme.muted)
                                    .accessibilityHidden(true)
                                Text(PhoneMessages.uiChangeReaderGenerated(count: files.generated.count))
                                    .font(PhoneFont.summary).foregroundStyle(PhoneTheme.secondary)
                            }
                        } counts: { ChangeCounts(counts: PhoneLineCounts(files.generated)) }
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(generatedOpen ? PhoneMessages.phoneTasksGroupExpanded() : PhoneMessages.phoneTasksGroupCollapsed())
                    .accessibilityIdentifier("change-generated")
                    if generatedOpen { ForEach(files.generated) { row($0, shown: $0.id == shown) } }
                }
            }
        }
        .accessibilityIdentifier("change-files")
    }

    private func row(_ file: PhoneChangedFile, shown: Bool) -> some View {
        Button { opened = file.id } label: {
            ChangeRow(shown: shown) {
                VStack(alignment: .leading, spacing: 2) {
                    (Text(file.folder).foregroundStyle(PhoneTheme.muted) + Text(file.name).foregroundStyle(PhoneTheme.text))
                        .font(PhoneFont.mono).environment(\.layoutDirection, .leftToRight)
                    ForEach(file.words, id: \.self) { Text($0).font(PhoneFont.caption).foregroundStyle(PhoneTheme.muted) }
                }
            } counts: { if file.hasLines { ChangeCounts(counts: PhoneLineCounts([file])) } }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(shown ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("change-file-\(file.id)")
    }

    private func page(_ file: PhoneChangedFile) -> some View {
        let opening = ChangeLinesHost.Opening(version: reading.files?.version ?? "", file: file)
        return ChangeLinesPage(host: lines, titled: !beside)
            .opacity(lines.drawn == opening ? 1 : 0)
            .overlay { if lines.drawn != opening { ProgressView(PhoneMessages.uiChangeReaderReading()) } }
            .onChange(of: opening, initial: true) { lines.open(opening) }
    }
}

/// One row of the list, the whole of it its touch area: what it names, then its counts at its end, or under it once the
/// text is too large for both.
private struct ChangeRow<Name: View, Counts: View>: View {
    let shown: Bool
    @ViewBuilder let name: Name
    @ViewBuilder let counts: Counts
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: PhoneTheme.space3))
        row {
            name.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            counts.fixedSize()
        }
        .padding(.horizontal, PhoneTheme.space4).padding(.vertical, 10).frame(minHeight: 44)
        .background(shown ? PhoneTheme.raised : .clear)
        .overlay(alignment: .bottom) { Rectangle().fill(PhoneTheme.line).frame(height: 1).padding(.leading, PhoneTheme.space4) }
        .contentShape(Rectangle())
    }
}

private struct ChangeCounts: View {
    let counts: PhoneLineCounts
    var body: some View {
        HStack(spacing: PhoneTheme.space2) {
            Text(counts.addedShown).foregroundStyle(PhoneTheme.ok)
            Text(counts.deletedShown).foregroundStyle(PhoneTheme.danger)
        }
        .font(PhoneFont.micro).monospacedDigit().environment(\.layoutDirection, .leftToRight)
        .accessibilityElement(children: .ignore).accessibilityLabel(counts.spoken)
    }
}
