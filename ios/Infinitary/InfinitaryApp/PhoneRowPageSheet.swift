import InfinitaryKit
import SwiftUI
import UIKit

/// A Settings page that changes things (docs/ios.md, "Settings pages that change"), drawn row by row as the computer's
/// script answers it: one sheet over Settings. Every kind of row in the script's closed list is drawn here.
struct PhoneRowPageSheet: View {
    let pages: PhoneRowPages
    let page: PhoneRowPage
    /// What is typed and not sent yet, by row: in this view alone, and gone with the page.
    @State private var drafts: [String: String] = [:]
    /// The keyboard's place: a question's No while it stands, then the row it took the place of.
    @State private var lands: String?
    @FocusState private var typing: String?
    @Environment(\.openURL) private var openURL

    /// One stretch of rows: those of a list share one card, the rest stand alone.
    private struct Block: Identifiable { let id: String; let listed: Bool; var rows: [PhoneSettingRow] }
    private var blocks: [Block] {
        page.rows.reduce(into: []) { blocks, row in
            let listed = Self.isListed(row)
            if listed, blocks.last?.listed == true { blocks[blocks.count - 1].rows.append(row) }
            else { blocks.append(Block(id: row.id, listed: listed, rows: [row])) }
        }
    }
    private static func isListed(_ row: PhoneSettingRow) -> Bool {
        switch row.kind {
        case .line, .switch, .link: true
        // A way in, and a thing to pick from a list, are rows; the rest of what presses is a button.
        case .action: row.opens == true || row.note != nil
        default: false
        }
    }

    private var stops: [PhoneStop] {
        page.rows.flatMap { row -> [PhoneStop] in
            switch row.kind {
            case .switch: [PhoneStop(id: row.id, press: { toggle(row) })]
            case .pick: (row.options ?? []).map { option in PhoneStop(id: Self.stop(row, option), press: { pick(row, option) }) }
            case .text, .longText, .sealed, .amount, .hours: [PhoneStop(id: row.id, press: { if row.live { typing = row.id } })]
            case .action: [PhoneStop(id: row.id, press: { press(row) })]
            case .question: [PhoneStop(id: row.id + "-yes", press: { pages.press(row.id, "yes") }),
                             PhoneStop(id: row.id + "-no", press: { pages.press(row.id, "no") })]
            case .copy: [PhoneStop(id: row.id, press: { copy(row) })]
            case .link: [PhoneStop(id: row.id, press: { open(row) })]
            case .line, .note, .group, .progress: []
            }
        }
    }
    private var question: String? { page.rows.first { $0.kind == .question }?.id }
    private static func stop(_ row: PhoneSettingRow, _ option: PhoneSettingRow.Option) -> String { "\(row.id)=\(option.id)" }

    var body: some View {
        NavigationStack {
            PhoneStopsPage(stops: stops, active: typing == nil, lands: lands, back: pages.back) { ring in
                Text(page.title).font(PhoneFont.title).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader).accessibilityIdentifier("row-page-title")
                if let problem = page.problem, problem.row == nil { self.problem(problem.text) }
                ForEach(blocks) { block in
                    if block.listed {
                        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                            PhoneList { ForEach(block.rows) { listed($0, ring) } }
                            if let problem = page.problem, block.rows.contains(where: { $0.id == problem.row }) { self.problem(problem.text) }
                        }
                    } else if let row = block.rows.first {
                        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                            alone(row, ring)
                            if let problem = page.problem, problem.row == row.id { self.problem(problem.text) }
                        }
                    }
                }
            }
            // A page under another starts at its own top, and keeps nothing typed on the last one.
            .id(page.id)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if page.under {
                        Button(action: pages.back) { Label(PhoneMessages.shellTopBarBack(), systemImage: "chevron.backward") }
                            .keyboardShortcut("[", modifiers: .command).accessibilityIdentifier("row-page-back")
                    } else {
                        Button(PhoneMessages.phoneCommonClose()) { pages.close() }.accessibilityIdentifier("row-page-close")
                    }
                }
                if page.under {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(PhoneMessages.phoneCommonClose()) { pages.close() }.accessibilityIdentifier("row-page-close")
                    }
                }
            }
        }
        .onChange(of: page.id) { drafts = [:]; typing = nil; lands = nil }
        .onChange(of: question) { was, asked in
            lands = asked.map { $0 + "-no" } ?? was.map { String($0.trimmingPrefix("ask:")) }
        }
        .onChange(of: page.problem) { _, problem in
            if let problem { AccessibilityNotification.Announcement(problem.text).post() }
        }
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .presentationDragIndicator(.visible).phoneSheetSurface()
    }

    private func problem(_ text: String) -> some View {
        Text(text).font(PhoneFont.callout).foregroundStyle(PhoneTheme.warning)
            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("row-page-problem")
    }

    // MARK: What a press does

    private func toggle(_ row: PhoneSettingRow) { if row.live { pages.press(row.id, row.on == true ? "off" : "on") } }
    private func press(_ row: PhoneSettingRow) { if row.live { pages.press(row.id) } }
    private func pick(_ row: PhoneSettingRow, _ option: PhoneSettingRow.Option) {
        if row.live, option.off != true, option.id != row.value { pages.press(row.id, option.id) }
    }
    private func copy(_ row: PhoneSettingRow) { UIPasteboard.general.string = row.text }
    private func open(_ row: PhoneSettingRow) { if let url = row.url.flatMap(URL.init(string:)), url.scheme == "https" { openURL(url) } }

    private func save(_ row: PhoneSettingRow) {
        guard row.live else { return }
        // The field shows what the page holds from here on: what was sent while it is on its way, then what was kept.
        let typed = drafts
        typing = nil
        for key in [row.id, "\(row.id)-from", "\(row.id)-to"] { drafts[key] = nil }
        let text = typed[row.id] ?? row.value ?? ""
        switch row.kind {
        case .sealed: if let words = typed[row.id], !words.isEmpty { pages.seal(row.id, words) }
        case .amount: pages.press(row.id, text.replacingOccurrences(of: ",", with: "."))
        case .hours: pages.press(row.id, "\(typed["\(row.id)-from"] ?? row.from ?? "")-\(typed["\(row.id)-to"] ?? row.to ?? "")")
        default: pages.press(row.id, text)
        }
    }

    // MARK: Rows of a list

    @ViewBuilder private func listed(_ row: PhoneSettingRow, _ ring: PhoneStopRing) -> some View {
        switch row.kind {
        case .switch:
            HStack(spacing: PhoneTheme.space3) {
                words(row)
                Spacer(minLength: 0)
                if row.busy == true { ProgressView().controlSize(.small) }
                Toggle(row.label ?? "", isOn: Binding(get: { row.on == true }, set: { _ in toggle(row) }))
                    .labelsHidden().tint(PhoneTheme.accent).disabled(!row.live)
                    .accessibilityHint(row.note ?? "").accessibilityIdentifier("row-\(row.id)").padding(.trailing, 3)
            }
            .modifier(PhoneRowInset()).phoneStop(row.id, ring)
        case .action, .link:
            Button { if row.kind == .link { open(row) } else { press(row) } } label: {
                HStack(spacing: PhoneTheme.space3) {
                    words(row)
                    Spacer(minLength: 0)
                    if row.busy == true { ProgressView().controlSize(.small) }
                    if let value = row.value { Text(value).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary) }
                    if row.opens == true { PhoneSymbol.rowChevron.foregroundStyle(PhoneTheme.muted).accessibilityHidden(true) }
                }
                .modifier(PhoneRowInset())
            }
            .buttonStyle(PhoneRowStyle()).disabled(!row.live).accessibilityIdentifier("row-\(row.id)").phoneStop(row.id, ring)
        default:
            HStack(alignment: .firstTextBaseline, spacing: PhoneTheme.space3) {
                words(row)
                Spacer(minLength: 0)
                if let value = row.value {
                    Text(value).font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary).multilineTextAlignment(.trailing)
                }
            }
            .modifier(PhoneRowInset()).accessibilityElement(children: .combine).accessibilityIdentifier("row-\(row.id)")
        }
    }

    private func words(_ row: PhoneSettingRow) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(row.label ?? "").font(PhoneFont.body).foregroundStyle(row.tone == .danger ? PhoneTheme.danger : PhoneTheme.text)
            if let note = row.note { Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
        }
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
    }

    // MARK: Rows that stand alone

    @ViewBuilder private func alone(_ row: PhoneSettingRow, _ ring: PhoneStopRing) -> some View {
        switch row.kind {
        case .group:
            if let label = row.label { Text(label).font(PhoneFont.headline).accessibilityAddTraits(.isHeader) }
            if let note = row.note {
                Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
            }
        case .pick: options(row, ring)
        case .text, .longText, .sealed, .amount, .hours: field(row, ring)
        case .action:
            PhoneChoiceRow {
                Button(row.label ?? "") { press(row) }
                    .buttonStyle(PhoneChoiceStyle(primary: row.tone == .primary, danger: row.tone == .danger))
                    .disabled(!row.live).accessibilityIdentifier("row-\(row.id)").phoneStop(row.id, ring)
            }
        case .question:
            Text(row.text ?? "").font(PhoneFont.callout).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("row-question")
            PhoneChoiceRow {
                Button(row.yes ?? "") { pages.press(row.id, "yes") }
                    .buttonStyle(PhoneChoiceStyle(primary: row.tone != .danger, danger: row.tone == .danger))
                    .accessibilityIdentifier("row-question-yes").phoneStop(row.id + "-yes", ring)
                Button(row.no ?? "") { pages.press(row.id, "no") }
                    .buttonStyle(PhoneChoiceStyle(.secondary)).accessibilityIdentifier("row-question-no").phoneStop(row.id + "-no", ring)
            }
        case .copy:
            if let label = row.label { PhoneSectionLabel(label) }
            HStack(spacing: PhoneTheme.space2) {
                Text(row.text ?? "").font(PhoneFont.data).textSelection(.enabled).environment(\.layoutDirection, .leftToRight)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { copy(row) } label: { Image(systemName: "doc.on.doc").frame(width: 44, height: 44) }
                    .buttonStyle(.plain).accessibilityLabel(PhoneMessages.cardNoteCopy()).phoneStop(row.id, ring)
            }
            .padding(.leading, PhoneTheme.space3).phoneInput().accessibilityIdentifier("row-\(row.id)")
        case .progress:
            HStack(spacing: PhoneTheme.space2) {
                if row.share == nil { ProgressView().controlSize(.small) }
                Text(row.label ?? "").font(PhoneFont.callout).foregroundStyle(PhoneTheme.secondary)
            }
            .accessibilityElement(children: .combine).accessibilityIdentifier("row-\(row.id)")
            if let share = row.share { ProgressView(value: min(max(share, 0), 1)).accessibilityLabel(row.label ?? "") }
        default:
            PhoneNoteLine(row.text ?? "", color: row.tone == .warn ? PhoneTheme.warning : PhoneTheme.secondary)
                .accessibilityIdentifier("row-\(row.id)")
        }
    }

    /// One choice as a list, the chosen one marked: a model's name needs its whole line, which segments cannot give.
    @ViewBuilder private func options(_ row: PhoneSettingRow, _ ring: PhoneStopRing) -> some View {
        if let note = row.note {
            Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
        }
        PhoneList {
            ForEach(row.options ?? []) { option in
                let on = option.id == row.value
                Button { pick(row, option) } label: {
                    HStack(spacing: PhoneTheme.space3) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                            if let note = option.note { Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
                        }
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        if on, row.busy == true { ProgressView().controlSize(.small) }
                        if on { Image(systemName: "checkmark").foregroundStyle(PhoneTheme.accent).accessibilityHidden(true) }
                    }
                    .modifier(PhoneRowInset())
                }
                .buttonStyle(PhoneRowStyle()).disabled(!row.live || option.off == true)
                .accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("row-\(row.id)=\(option.id)")
                .phoneStop(Self.stop(row, option), ring)
            }
        }
        .accessibilityElement(children: .contain).accessibilityLabel(row.label ?? "")
    }

    @ViewBuilder private func field(_ row: PhoneSettingRow, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            Text(row.label ?? "").font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).accessibilityHidden(true)
            if let standing = row.standing { Text(standing).font(PhoneFont.callout) }
            switch row.kind {
            case .hours:
                HStack(spacing: PhoneTheme.space2) {
                    time(row, "from", row.from)
                    Text("–").foregroundStyle(PhoneTheme.muted)
                    time(row, "to", row.to)
                }
            default: entry(row)
            }
            if let note = row.note {
                Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if let send = row.send {
                PhoneChoiceRow {
                    Button(send) { save(row) }.buttonStyle(PhoneChoiceStyle(.secondary))
                        .disabled(!row.live || (row.kind == .sealed && (drafts[row.id] ?? "").isEmpty))
                        .accessibilityIdentifier("row-\(row.id)-send")
                }
            }
        }
        .phoneStop(row.id, ring, outset: 3)
    }

    private func entry(_ row: PhoneSettingRow) -> some View {
        HStack(spacing: PhoneTheme.space2) {
            if let before = row.before { Text(before).foregroundStyle(PhoneTheme.muted) }
            Group {
                switch row.kind {
                case .sealed: SecureField(row.placeholder ?? "", text: draft(row))
                case .longText: TextField(row.placeholder ?? "", text: draft(row), axis: .vertical).lineLimit(3...12)
                default: TextField(row.placeholder ?? "", text: draft(row))
                }
            }
            .textFieldStyle(.phone).textInputAutocapitalization(.never).autocorrectionDisabled()
            .keyboardType(row.kind == .amount ? Self.amountKeys : .default).frame(maxWidth: row.kind == .amount ? 140 : .infinity)
            .focused($typing, equals: row.id).disabled(row.off == true && row.send != nil).submitLabel(row.send == nil ? .search : .done)
            .onSubmit { if row.send == nil { typing = nil } else { save(row) } }
            .onKeyPress(.escape) { typing = nil; return .handled }
            .accessibilityLabel(row.label ?? "").accessibilityIdentifier("row-\(row.id)")
            if let after = row.after { Text(after).foregroundStyle(PhoneTheme.muted) }
        }
    }

    /// A field with no button tells the page every keystroke, as a search does.
    private func draft(_ row: PhoneSettingRow) -> Binding<String> {
        Binding(get: { drafts[row.id] ?? (row.kind == .sealed ? "" : row.value ?? "") }, set: { text in
            drafts[row.id] = text
            if row.send == nil { pages.press(row.id, text) }
        })
    }

    private func time(_ row: PhoneSettingRow, _ side: String, _ now: String?) -> some View {
        let key = "\(row.id)-\(side)"
        return DatePicker(row.label ?? "", selection: Binding(
            get: { Self.date(drafts[key] ?? now ?? "00:00") }, set: { drafts[key] = Self.words($0) }), displayedComponents: .hourAndMinute)
            .labelsHidden().disabled(!row.live).accessibilityIdentifier("row-\(key)")
    }
    private static func date(_ words: String) -> Date {
        let parts = words.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.last ?? 0, second: 0, of: Date()) ?? Date()
    }
    private static func words(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    /// An iPad's decimal pad is a popover that swallows the first tap outside it, so an iPad types on its full keyboard.
    private static var amountKeys: UIKeyboardType {
        UIDevice.current.userInterfaceIdiom == .pad ? .numbersAndPunctuation : .decimalPad
    }
}

/// A list row's own room, the whole of it the touch area.
private struct PhoneRowInset: ViewModifier {
    func body(content: Content) -> some View {
        content.padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
    }
}

/// Shows an open page over Settings, and has it read again when the computer is back, the app is in front or a setting changed.
struct PhoneRowPageSteps: ViewModifier {
    let session: ReadOnlySession
    @Environment(PhoneRowPages.self) private var pages: PhoneRowPages?
    @Environment(\.scenePhase) private var phase

    private var up: Binding<Bool> { Binding(get: { pages?.page != nil }, set: { if !$0 { pages?.close() } }) }

    func body(content: Content) -> some View {
        content
            .onChange(of: session.contact) { pages?.returned() }
            .onChange(of: session.settingsRevision) { pages?.returned() }
            .onChange(of: phase) { _, phase in if phase == .active { pages?.returned() } }
            .onDisappear { pages?.close() }
            .sheet(isPresented: up) { if let pages, let page = pages.page { PhoneRowPageSheet(pages: pages, page: page) } }
    }
}
