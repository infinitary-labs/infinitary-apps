import CryptoKit
import Foundation
import Testing
@testable import InfinitaryKit

/// INF-7521's approved plan, part 3: the phone shows what the captain sent as the Mac does - each picture by the record
/// that sent it, each text file by its name and size - and never the preview, pointer or hint the first mate read (the
/// captain's words on the cut-file hint: "there's no need to show the user what we told first mate behind the scenes").
/// Each test replays the core's own readings (`scripts/generate-phone-conversation.ts`, `sent`).
struct PhoneSentTests {
    private struct Sent: Decodable {
        let lastTurn: PhoneLastTurn
        let strip: PhoneConversationPage
        let thread: [PhoneJSON]
        let crew: [PhoneCrew.Line]
    }

    private struct Reading: Decodable { let sent: Sent }

    private static let sent: Sent = {
        let url = Bundle.module.url(forResource: "PhoneConversation.generated", withExtension: "json", subdirectory: "Fixtures")!
        return try! JSONDecoder().decode(Reading.self, from: Data(contentsOf: url)).sent
    }()

    private var sent: Sent { Self.sent }

    @Test func aMessageWithAPasteShowsItsWordsAndItsFiles() throws {
        let round = try #require(sent.strip.rounds.first)
        #expect(round.shown == "why is the build slow?")
        #expect(round.files.map(\.shownName) == [PhoneMessages.sentFilePasted(), "vite.config.ts"])
        #expect(round.files.map(\.bytes) == [2869, 19])
        // `you`, which an older phone shows, names the files after the words and holds no preview either.
        #expect(round.you == "why is the build slow?\n[attached pasted-text.txt, vite.config.ts]")
        #expect(!round.shown.contains("full text:"))
    }

    @Test func theStripsLastTurnCarriesTheSameWordsAndFiles() throws {
        let round = try #require(PhoneConversation.strip(turn: sent.lastTurn, page: sent.strip.rounds, readAt: sent.lastTurn).first)
        #expect(round.shown == "why is the build slow?")
        #expect(round.files.count == 2)
        #expect(round.cue == "why is the build slow?")
    }

    @Test func aThreadLineShowsTheCaptainsWordsWithItsPicturesAndFilesApart() throws {
        let pictures = try #require(sent.thread.first)
        #expect(PhoneSentLine.words(pictures) == "like this one")
        let read = try #require(PhoneSentPictures(pictures["sent"]))
        #expect(read.pictures.map(\.name) == ["IMG_2041.png", "png"])
        #expect(read.owner["kind"].text == "card-message")
        let paste = try #require(sent.thread.last)
        #expect(PhoneSentLine.words(paste) == "here is the build log")
        #expect(PhoneSentFile.list(paste["files"]).map(\.shownName) == [PhoneMessages.sentFilePasted()])
        #expect(PhoneSentPictures(paste["sent"]) == nil)
    }

    @Test func aLineThatSentOnlyPicturesCuesThemOnTheCollapsedThread() throws {
        var line = try #require(sent.thread.first)
        guard case .object(var fields) = line else { Issue.record("a thread line is an object"); return }
        fields["words"] = .string("")
        line = .object(fields)
        #expect(PhoneSentLine.cue(line) == PhoneMessages.shellLastTurnPictureOnly())
    }

    @Test func aCrewmateTabLineShowsTheCaptainsWordsAndItsFileRows() throws {
        let line = try #require(sent.crew.first)
        #expect(line.words == "here is the build log")
        #expect(line.files?.map(\.shownName) == [PhoneMessages.sentFilePasted()])
        // An older phone reads `text`: the words and the file's name, never the preview.
        #expect(line.text == "here is the build log\n[attached pasted-text.txt]")
    }

    @Test func aCrewmateTabLineThatSentOnlyAFileIsNeverBlankForAnOlderPhone() throws {
        let line = try #require(sent.crew.last)
        #expect(line.words == "")
        #expect(line.files?.count == 1)
        #expect(line.text == "[attached pasted-text.txt]")
    }

    @Test func anOlderComputersLineShowsItsTextAsBefore() throws {
        let paste = try #require(sent.thread.last)
        guard case .object(var fields) = paste else { Issue.record("a thread line is an object"); return }
        fields["words"] = nil
        fields["files"] = nil
        #expect(PhoneSentLine.words(.object(fields)) == paste["text"].text)
    }

    // The approved plan's part "Open a sent file from any device": a sent file opens from its row on the phone, a copy
    // that is gone or was never made is said plainly, and a row from an older computer stays as it was.
    @Test func aSentFilesRowNamesItsRecordAndAPasteOrAnOlderComputersRowDoesNot() throws {
        let round = try #require(sent.strip.rounds.first)
        #expect(round.files.map { $0.open?.number } == [nil, 2])
        let open = try #require(round.files.last?.open)
        #expect(open.owner["kind"].text == "ask")
        #expect(open.owner["id"].text == "ask-paste")
        let older = PhoneSentFile.list(.array([.object(["name": .string("vite.config.ts"), "bytes": .number(19)])]))
        #expect(older.map(\.shownName) == ["vite.config.ts"])
        #expect(older.first?.open == nil)
    }

    @Test @MainActor func aTapShowsTheFileWithTheBytesThatWereSent() async throws {
        let store = PhoneCardFileStore(root: FileManager.default.temporaryDirectory
            .appendingPathComponent("phone-sent-tests-\(UUID().uuidString)", isDirectory: true))
        defer { store.sweep() }
        let data = Data("export default {};\n".utf8)
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let opening = PhoneCardFileOpening(store: store)
        opening.startSent("sent-file-2") { offset in
            .object([
                "state": .string("ready"), "name": .string("vite.config.ts"), "sha256": .string(sha),
                "offset": .number(Double(offset)), "data": .string(data.base64EncodedString()),
                "bytes": .number(Double(data.count)),
            ])
        }
        await opening.pending?.value
        let copy = try #require(opening.shown)
        #expect(copy.lastPathComponent == "vite.config.ts")
        #expect(try Data(contentsOf: copy) == data)
    }

    @Test @MainActor func aCopyThatIsGoneChangedOrNeverMadeIsSaidOnItsRow() async throws {
        let store = PhoneCardFileStore(root: FileManager.default.temporaryDirectory
            .appendingPathComponent("phone-sent-tests-\(UUID().uuidString)", isDirectory: true))
        defer { store.sweep() }
        let said = [("gone", PhoneMessages.sentPictureGone()), ("changed", PhoneMessages.sentPictureGone()),
                    ("reference", PhoneMessages.sentFileStays())]
        for (state, words) in said {
            let opening = PhoneCardFileOpening(store: store)
            opening.startSent("sent-file-1") { _ in .object(["state": .string(state)]) }
            await opening.pending?.value
            #expect(opening.failures["sent-file-1"] == words, "\(state)")
            #expect(opening.shown == nil)
        }
    }
}
