import Foundation
import Testing
@testable import InfinitaryKit

/// A card's change as the computer answers it (docs/ios.md, "A change's lines"): each file keeps its place in the list,
/// which is all a read of its lines may name, and says what the change did to it. Android's PhoneChangeTest reads the same.
@Suite struct PhoneChangeTests {
    private func answer(_ text: String) throws -> PhoneChangeAnswer {
        try PhoneChangeAnswer(JSONDecoder().decode(PhoneJSON.self, from: Data(text.utf8)))
    }

    private static let files = """
    {"state":"ready","version":"abc1234","newer":"def5678","files":[
      {"path":"art/logo.png","change":"changed","kind":"picture","added":0,"deleted":0,"generated":false,"sizeBefore":900,"sizeAfter":6144},
      {"path":"made/table.gen.ts","change":"changed","kind":"text","added":1,"deleted":1,"generated":true},
      {"path":"src/items.ts","from":"src/list.ts","change":"renamed","kind":"text","added":1200,"deleted":2,"generated":false},
      {"path":"run.sh","change":"changed","kind":"text","added":0,"deleted":0,"generated":false,"runs":true},
      {"path":"old.ts","from":"older.ts","change":"renamed","kind":"text","added":0,"deleted":0,"generated":false},
      {"path":"gone.py","change":"deleted","kind":"text","added":0,"deleted":2,"generated":false}]}
    """

    @Test func theFilesKeepTheirPlacesAndSayWhatTheChangeDid() throws {
        guard case .ready(let change) = try answer(Self.files) else { Issue.record("The change must open"); return }
        #expect(change.version == "abc1234")
        #expect(change.newer == "def5678")
        #expect(change.count == 6)
        #expect(change.written.map(\.id) == [0, 2, 3, 4, 5])
        #expect(change.generated.map(\.id) == [1])
        #expect(change.written.map(\.words) == [
            ["Changed picture", "900 B → 6 KB"], ["Renamed from src/list.ts"], ["Can now run as a program"], ["Renamed from older.ts"], ["Deleted file"],
        ])
        #expect(change.written.map(\.hasLines) == [false, true, false, false, true])
        #expect(change.written[1].folder == "src/")
        #expect(change.written[1].name == "items.ts")
        #expect(change.written[2].folder == "")
        let counts = PhoneLineCounts(change.all)
        #expect([counts.addedShown, counts.deletedShown] == ["+1,201", "\u{2212}5"])
        #expect(counts.spoken == PhoneMessages.settleLinesRest(added: "1,201", deleted: "5"))
    }

    @Test func aVersionOutOfReachNamesItsComputer() throws {
        #expect(try answer(#"{"state":"unavailable","computer":"Studio Mac"}"#) == .unavailable(computer: "Studio Mac"))
        #expect(try answer(#"{"state":"unavailable"}"#) == .unavailable(computer: nil))
    }

    @Test func anAnswerWithAFileItCannotReadIsRefused() {
        for broken in [#"{"state":"later"}"#, #"{"state":"ready","files":[]}"#, #"{"state":"ready","version":"abc1234","files":[{"path":"a"}]}"#] {
            #expect(throws: PhoneError.self) { try answer(broken) }
        }
    }
}
