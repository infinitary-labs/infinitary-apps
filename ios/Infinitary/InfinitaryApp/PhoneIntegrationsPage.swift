import InfinitaryKit
import SwiftUI
import UIKit

/// Settings → Integrations on the phone: Google's row, then every other integration the computer holds and the ones
/// this phone can add (docs/ios.md, "Integrations from the phone"). Pressing one opens its steps.
struct PhoneIntegrationsView: View {
    let session: ReadOnlySession
    let google: PhoneGoogle?
    let connections: PhoneConnections?
    let back: () -> Void

    private var page: PhoneConnectionsPage? { connections?.listed }
    private var stops: [PhoneStop] {
        (page?.rows ?? []).map { row in PhoneStop(id: row.id, press: { connections?.open(row.id) }) }
            + (page?.adds ?? []).filter { $0.off != true }.map { add in PhoneStop(id: Self.stop(add), press: { connections?.add(add.what) }) }
    }
    private static func stop(_ add: PhoneConnectionsPage.Add) -> String { "add-\(add.what)" }

    var body: some View {
        // The steps' sheet, and Google's own field, keep the keys while they are up.
        PhoneStopsPage(stops: stops, active: connections?.step == nil && google?.stage ?? .idle == .idle, back: back) { ring in
            // INF-3454's phone part: Google's row, under Integrations as on the computer.
            if let google { PhoneGoogleSection(session: session, google: google, notYet: page?.notYet, checking: page?.checking == true) }
            if let page { listed(page, ring) }
        }
    }

    @ViewBuilder private func listed(_ page: PhoneConnectionsPage, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if !page.rows.isEmpty {
                PhoneSectionLabel(page.title)
                PhoneList {
                    ForEach(page.rows) { row in
                        Button { connections?.open(row.id) } label: {
                            HStack(spacing: PhoneTheme.space3) {
                                PhoneDot(tone: row.tone)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(row.name).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                                    if !row.line.isEmpty {
                                        Text(row.line).font(PhoneFont.caption)
                                            .foregroundStyle(row.tone == .danger ? PhoneTheme.danger : PhoneTheme.secondary)
                                    }
                                }.multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                                PhoneSymbol.rowChevron.foregroundStyle(PhoneTheme.muted).accessibilityHidden(true)
                            }
                            .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(PhoneRowStyle())
                        .accessibilityIdentifier("connection-\(row.name)").phoneStop(row.id, ring)
                    }
                }
            }
        }
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            if let blocked = page.blocked {
                PhoneNoteLine(blocked, color: page.checking == true ? PhoneTheme.secondary : PhoneTheme.warning).accessibilityIdentifier("connections-blocked")
            }
            if let unable = page.unable { PhoneNoteLine(unable).accessibilityIdentifier("connections-unable") }
            if !page.adds.isEmpty {
                PhoneSectionLabel(page.addTitle)
                PhoneList {
                    ForEach(page.adds) { add in
                        Button { connections?.add(add.what) } label: {
                            HStack(spacing: PhoneTheme.space3) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(add.label).font(PhoneFont.body).foregroundStyle(add.off == true ? PhoneTheme.muted : PhoneTheme.text)
                                    if let note = add.note { Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
                                }.multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                                PhoneSymbol.plus.image.foregroundStyle(PhoneTheme.muted).accessibilityHidden(true)
                            }
                            .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(PhoneRowStyle()).disabled(add.off == true)
                        .accessibilityIdentifier("connection-add-\(add.what)").phoneStop(Self.stop(add), ring)
                    }
                }
            }
        }
    }
}

/// The steps of connecting, signing in again to and disconnecting an integration, drawn as the computer's script
/// answers them, and what the integration may do without asking, which this phone only shows.
struct PhoneConnectionSheet: View {
    @Bindable var connections: PhoneConnections
    let step: PhoneConnectionStep
    @State private var drafts: [String: String] = [:]
    @State private var copied: Int?
    @State private var opened: Set<String> = []
    @FocusState private var typing: String?
    @Environment(\.openURL) private var openURL

    /// The bar's own Close stands for a step's.
    private var buttons: [PhoneSignInStep.Button] { step.buttons.filter { $0.id != "close" } }
    private var stops: [PhoneStop] {
        step.choices.map { choice in PhoneStop(id: choice.id, press: { connections.press(choice.id) }) }
            + step.how.enumerated().flatMap { at, how in
                (how.link.flatMap { link in URL(string: link.url).map { url in [PhoneStop(id: Self.link(at), press: { openURL(url) })] } } ?? [])
                    + (how.copy.map { copy in [PhoneStop(id: Self.copy(at), press: { take(copy, at) })] } ?? [])
            }
            + (step.form?.fields ?? []).map { field in PhoneStop(id: Self.field(field.id), press: { typing = field.id }) }
            + step.links.compactMap { link in URL(string: link.url).map { url in PhoneStop(id: link.url, press: { openURL(url) }) } }
            + buttons.map { button in PhoneStop(id: button.id, press: { if button.busy != true { connections.press(button.id) } }) }
            + (step.rules?.groups ?? []).map { group in PhoneStop(id: Self.rule(group.id), press: { toggle(group.id) }) }
    }
    private static func link(_ at: Int) -> String { "how-\(at)-link" }
    private static func copy(_ at: Int) -> String { "how-\(at)-copy" }
    private static func field(_ id: String) -> String { "field-\(id)" }
    private static func rule(_ id: String) -> String { "rule-\(id)" }

    private var pageUp: Binding<Bool> {
        Binding(get: { connections.page != nil }, set: { if !$0 { connections.page = nil } })
    }

    var body: some View {
        NavigationStack {
            PhoneStopsPage(stops: stops, active: typing == nil && connections.page == nil, hasFields: true, back: connections.close) { ring in
                PhoneStepHead(title: step.title, lines: step.lines)
                if !step.how.isEmpty { how(ring) }
                if !step.choices.isEmpty { PhoneSignInChoices(choices: step.choices, ring: ring) { connections.press($0) } }
                if let form = step.form { entry(form, ring) }
                ForEach(Array(step.notes.enumerated()), id: \.offset) { at, note in
                    PhoneNoteLine(note).accessibilityIdentifier("sign-in-note-\(at)")
                }
                ForEach(step.links, id: \.url) { link in
                    if let url = URL(string: link.url) {
                        Link(link.label, destination: url).font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).frame(minHeight: 44)
                            .phoneStop(link.url, ring)
                    }
                }
                PhoneStepFoot(waiting: step.waiting, problem: step.problem, buttons: buttons, foot: step.foot, ring: ring) { connections.press($0) }
                if let rules = step.rules { shown(rules, ring) }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(PhoneMessages.phoneCommonClose()) { connections.close() }.accessibilityIdentifier("sign-in-close")
                }
            }
        }
        .onChange(of: step.id, initial: true) {
            drafts = (step.form?.fields ?? []).reduce(into: [:]) { $0[$1.id] = $1.value ?? "" }
            copied = nil; opened = []
        }
        .onChange(of: step.problem) { _, problem in
            if let problem { AccessibilityNotification.Announcement(problem).post() }
        }
        .sheet(isPresented: pageUp) {
            if let url = connections.page { PhoneSignInPageView(url: url).ignoresSafeArea() }
        }
        // A pull that slips never stops a sign-in under way: Cancel and Close do.
        .interactiveDismissDisabled(step.waiting != nil || step.form != nil)
        .font(PhoneFont.body).foregroundStyle(PhoneTheme.text).tint(PhoneTheme.accent)
        .presentationDragIndicator(.visible).phoneSheetSurface()
    }

    @ViewBuilder private func how(_ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space4) {
            ForEach(Array(step.how.enumerated()), id: \.offset) { at, how in
                VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                    (step.how.count > 1 ? Text("\(at + 1). ").bold() + Text(how.text) : Text(how.text))
                        .font(PhoneFont.callout).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("sign-in-how-\(at)")
                    if let link = how.link, let url = URL(string: link.url) {
                        Link(link.label, destination: url).font(PhoneFont.callout).foregroundStyle(PhoneTheme.accent).frame(minHeight: 44)
                            .accessibilityIdentifier("sign-in-how-\(at)-link").phoneStop(Self.link(at), ring)
                    }
                    if let copy = how.copy {
                        HStack(spacing: PhoneTheme.space3) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(copy.label).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                                Text(copy.value).font(PhoneFont.data).textSelection(.enabled).lineLimit(8)
                                    .environment(\.layoutDirection, .leftToRight)
                                    .accessibilityIdentifier("sign-in-how-\(at)-value")
                            }
                            Spacer(minLength: 0)
                            Button(copied == at ? PhoneMessages.integrationsMcpOwnAppCopied() : PhoneMessages.integrationsMcpOwnAppCopy()) { take(copy, at) }
                                .buttonStyle(PhoneChoiceStyle(.secondary))
                                .accessibilityIdentifier("sign-in-how-\(at)-copy").phoneStop(Self.copy(at), ring)
                        }
                        .padding(PhoneTheme.space3).phoneInput()
                    }
                }
            }
        }
    }

    private func take(_ copy: PhoneConnectionStep.How.Copy, _ at: Int) {
        UIPasteboard.general.string = copy.value
        copied = at
        AccessibilityNotification.Announcement(PhoneMessages.integrationsMcpOwnAppCopied()).post()
    }

    private func filled(_ form: PhoneConnectionStep.Form) -> Bool {
        form.fields.allSatisfy { $0.optional == true || !(drafts[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private func send(_ form: PhoneConnectionStep.Form) {
        guard filled(form), !connections.sending else { return }
        typing = nil
        let values = drafts
        // A key leaves the field with the press that sends it.
        for field in form.fields where field.secret { drafts[field.id] = "" }
        connections.submit(values)
    }

    @ViewBuilder private func entry(_ form: PhoneConnectionStep.Form, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space4) {
            ForEach(form.fields) { field in
                let text = Binding(get: { drafts[field.id] ?? "" }, set: { drafts[field.id] = $0 })
                VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                    Text(field.label).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary).accessibilityHidden(true)
                    Group {
                        if field.secret { SecureField(field.placeholder ?? "", text: text) }
                        else { TextField(field.placeholder ?? "", text: text) }
                    }
                    .textFieldStyle(.phone).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($typing, equals: field.id).submitLabel(form.fields.last?.id == field.id ? .go : .next)
                    .onSubmit { next(after: field, in: form) }
                    .onKeyPress(.escape) { connections.close(); return .handled }
                    .accessibilityLabel(field.label).accessibilityIdentifier("sign-in-field-\(field.id)").phoneStop(Self.field(field.id), ring)
                    if let hint = field.hint { Text(hint).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
                }
            }
            PhoneChoiceRow {
                Button(form.send) { send(form) }
                    .buttonStyle(PhoneChoiceStyle(primary: !step.buttons.contains { $0.tone == .primary }))
                    .disabled(!filled(form) || connections.sending).accessibilityIdentifier("sign-in-send")
            }
        }
    }

    /// Return moves to the field below, and sends from the last one.
    private func next(after field: PhoneConnectionStep.Form.Field, in form: PhoneConnectionStep.Form) {
        guard let at = form.fields.firstIndex(where: { $0.id == field.id }) else { return }
        if form.fields.indices.contains(at + 1) { typing = form.fields[at + 1].id } else { send(form) }
    }

    private func toggle(_ id: String) { if opened.remove(id) == nil { opened.insert(id) } }

    @ViewBuilder private func shown(_ rules: PhoneConnectionStep.Rules, _ ring: PhoneStopRing) -> some View {
        VStack(alignment: .leading, spacing: PhoneTheme.space2) {
            PhoneSectionLabel(rules.title)
            PhoneList {
                ForEach(rules.groups) { group in
                    VStack(alignment: .leading, spacing: 0) {
                        Button { toggle(group.id) } label: {
                            HStack(spacing: PhoneTheme.space3) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(group.label).font(PhoneFont.body).foregroundStyle(PhoneTheme.text)
                                    Text(group.rule).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                                    if let note = group.note { Text(note).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary) }
                                }.multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                                PhoneSymbol.chevron.image.foregroundStyle(PhoneTheme.muted)
                                    .rotationEffect(.degrees(opened.contains(group.id) ? -90 : 90)).accessibilityHidden(true)
                            }
                            .padding(.horizontal, PhoneTheme.space4).padding(.vertical, PhoneTheme.space3)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(PhoneRowStyle())
                        .accessibilityIdentifier("sign-in-rule-\(group.id)").phoneStop(Self.rule(group.id), ring)
                        if opened.contains(group.id) {
                            VStack(alignment: .leading, spacing: PhoneTheme.space2) {
                                ForEach(Array(group.actions.enumerated()), id: \.offset) { _, action in
                                    HStack(alignment: .firstTextBaseline, spacing: PhoneTheme.space3) {
                                        Text(action.label).font(PhoneFont.callout)
                                        Spacer(minLength: 0)
                                        Text(action.rule).font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
                                    }.accessibilityElement(children: .combine)
                                }
                            }
                            .padding(.horizontal, PhoneTheme.space4).padding(.bottom, PhoneTheme.space3)
                        }
                    }
                }
            }
            PhoneNoteLine(rules.note).accessibilityIdentifier("sign-in-rules-note")
        }
    }
}

/// Keeps the connections read while Settings is open, and shows their steps over it.
struct PhoneConnectionSteps: ViewModifier {
    let session: ReadOnlySession
    @Environment(PhoneConnections.self) private var connections: PhoneConnections?
    @Environment(\.scenePhase) private var phase

    private var up: Binding<Bool> { Binding(get: { connections?.step != nil }, set: { if !$0 { connections?.close() } }) }

    func body(content: Content) -> some View {
        content
            .task { if let connections { await session.follow { await connections.read() } } }
            .onChange(of: session.contact) { connections?.returned() }
            .onChange(of: phase) { _, phase in if phase == .active { connections?.returned() } }
            .sheet(isPresented: up) {
                if let connections, let step = connections.step { PhoneConnectionSheet(connections: connections, step: step) }
            }
    }
}
