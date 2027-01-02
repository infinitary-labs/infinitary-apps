import Foundation

/// One file of a card's change, as the computer names it (`changedFileSchema`, src/shared/changeLines.ts).
public struct PhoneChangedFile: Identifiable, Sendable, Equatable {
    /// Its place in the change's list, which is how a read names it: no ask ever carries a path.
    public let id: Int
    public let path: String
    public let change: String
    public let kind: String
    public let added: Int
    public let deleted: Int
    public let generated: Bool
    /// What the change did to the file besides its lines, each in a few words (`changeWords`, ChangeReader.tsx).
    public let words: [String]
    public var hasLines: Bool { added > 0 || deleted > 0 }
    /// The path up to its name, which a view draws quiet so the name reads first.
    public var folder: String { path.lastIndex(of: "/").map { String(path[...$0]) } ?? "" }
    public var name: String { String(path.dropFirst(folder.count)) }

    init?(_ value: PhoneJSON, at place: Int) {
        guard let path = value["path"].text, let change = value["change"].text, let kind = value["kind"].text,
              let added = value["added"].numeric, let deleted = value["deleted"].numeric else { return nil }
        id = place
        self.path = path; self.change = change; self.kind = kind
        self.added = Int(added); self.deleted = Int(deleted)
        generated = value["generated"].flag
        words = Self.words(value, change: change, kind: kind, hasLines: added > 0 || deleted > 0)
    }

    private static func words(_ value: PhoneJSON, change: String, kind: String, hasLines: Bool) -> [String] {
        var words: [String] = []
        if let from = value["from"].text { words.append(PhoneMessages.uiChangeReaderRenamed(path: from)) }
        let before = value["sizeBefore"].numeric, after = value["sizeAfter"].numeric
        // A file only renamed says its old name and no more.
        if !(change == "renamed" && !hasLines && before == after), let did = did(change, kind) { words.append(did) }
        if case .bool(let runs) = value["runs"] {
            words.append(runs ? PhoneMessages.uiChangeReaderRuns() : PhoneMessages.uiChangeReaderRunsNoMore())
        }
        if kind != "text" {
            let sizes = [before, after].map { $0.map { PhoneFileSize.words(Int($0)) } }
            if let before = sizes[0], let after = sizes[1], before != after {
                words.append(PhoneMessages.uiChangeReaderSizes(after: after, before: before))
            } else if let only = sizes[1] ?? sizes[0] { words.append(only) }
        }
        return words
    }

    private static func did(_ change: String, _ kind: String) -> String? {
        switch (kind, change) {
        case ("picture", "added"): PhoneMessages.uiChangeReaderKindPicture()
        case ("picture", "deleted"): PhoneMessages.uiChangeReaderKindPictureDeleted()
        case ("picture", _): PhoneMessages.uiChangeReaderKindPictureChanged()
        case ("binary", "added"): PhoneMessages.uiChangeReaderKindBinary()
        case ("binary", "deleted"): PhoneMessages.uiChangeReaderKindBinaryDeleted()
        case ("binary", _): PhoneMessages.uiChangeReaderKindBinaryChanged()
        case ("link", "added"): PhoneMessages.uiChangeReaderKindLink()
        case ("link", "deleted"): PhoneMessages.uiChangeReaderKindLinkDeleted()
        case ("link", _): PhoneMessages.uiChangeReaderKindLinkChanged()
        case ("submodule", "added"): PhoneMessages.uiChangeReaderKindSubmodule()
        case ("submodule", "deleted"): PhoneMessages.uiChangeReaderKindSubmoduleDeleted()
        case ("submodule", _): PhoneMessages.uiChangeReaderKindSubmoduleChanged()
        case (_, "added"): PhoneMessages.uiChangeReaderKindText()
        case (_, "deleted"): PhoneMessages.uiChangeReaderKindTextDeleted()
        default: nil
        }
    }
}

/// Lines added and deleted, as a row draws them and as VoiceOver says them (`Counts`, ChangeReader.tsx).
public struct PhoneLineCounts: Sendable, Equatable {
    public let added: Int
    public let deleted: Int
    public init(_ files: some Sequence<PhoneChangedFile>) {
        var added = 0, deleted = 0
        for file in files { added += file.added; deleted += file.deleted }
        self.added = added; self.deleted = deleted
    }
    private static func number(_ count: Int) -> String { count.formatted(.number.locale(PhoneFormats.locale)) }
    public var addedShown: String { "+\(Self.number(added))" }
    public var deletedShown: String { "\u{2212}\(Self.number(deleted))" }
    public var spoken: String { PhoneMessages.settleLinesRest(added: Self.number(added), deleted: Self.number(deleted)) }
}

/// The files of the change a card offers (docs/ios.md, "A change's lines"): the version they are of, and the card's
/// newest one once it has moved on. The computer puts the written files first and the generated ones after them.
public struct PhoneChangeFiles: Sendable, Equatable {
    public let version: String
    public let newer: String?
    public let written: [PhoneChangedFile]
    public let generated: [PhoneChangedFile]
    public var count: Int { written.count + generated.count }
    public var all: [PhoneChangedFile] { written + generated }
}

public enum PhoneChangeAnswer: Sendable, Equatable {
    case ready(PhoneChangeFiles)
    /// This version cannot be read now; the computer that alone holds it, when that is why.
    case unavailable(computer: String?)

    public init(_ value: PhoneJSON) throws {
        switch value["state"].text {
        case "unavailable": self = .unavailable(computer: value["computer"].text)
        case "ready":
            guard let version = value["version"].text, case .array(let listed) = value["files"] else { throw PhoneError.invalidReply }
            let files = try listed.enumerated().map { place, file in
                guard let file = PhoneChangedFile(file, at: place) else { throw PhoneError.invalidReply }
                return file
            }
            self = .ready(PhoneChangeFiles(version: version, newer: value["newer"].text,
                                           written: files.filter { !$0.generated }, generated: files.filter(\.generated)))
        default: throw PhoneError.invalidReply
        }
    }

    /// The answer's text read off the main thread: a change can list thousands of files.
    @concurrent public nonisolated static func read(_ answer: String) async throws -> PhoneChangeAnswer {
        try PhoneChangeAnswer(JSONDecoder().decode(PhoneJSON.self, from: Data(answer.utf8)))
    }
}
