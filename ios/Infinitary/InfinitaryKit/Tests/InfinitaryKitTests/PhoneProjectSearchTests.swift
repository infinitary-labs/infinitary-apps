import Foundation
import Testing
@testable import InfinitaryKit

/// https://github.com/infinitary-labs/infinitary-apps/issues/3631: the phone's Projects page narrows its rows by the
/// computer's rule (`settings/projectSearch.ts`). Fixture: the page in the shape the Settings script answers.
struct PhoneProjectSearchTests {
    private func page(searchable: Bool) throws -> PhoneProjectsPage {
        let rows = [("atlas", "ATL"), ("harbor-ledger", "HBL"), ("juniper", "JNP"), ("İstanbul", "STB")].map { name, key -> [String: Any] in
            var row: [String: Any] = [
                "id": name, "name": name, "line": "", "personal": false, "notes": [String](),
                "delivery": ["title": "", "description": "", "value": "pr", "choices": [String]()],
                "asks": ["title": "", "label": "", "description": "", "fixed": false, "asksFirst": true],
                "rigor": ["title": "", "description": "", "value": "standard", "choices": [String]()],
            ]
            if searchable { row["terms"] = [name, key] }
            return row
        }
        var page: [String: Any] = ["summary": "", "projects": rows, "foot": ""]
        if searchable { page["search"] = ["label": "Search by name or key", "noMatch": "No project matches", "clear": "Clear"] }
        return try JSONDecoder().decode(PhoneProjectsPage.self, from: JSONSerialization.data(withJSONObject: page))
    }

    @Test func typedWordsKeepTheRowsTheyAreIn() throws {
        let page = try page(searchable: true)
        #expect(page.found("LEDG").map(\.id) == ["harbor-ledger"])
        #expect(page.found("  hbl ").map(\.id) == ["harbor-ledger"])
        #expect(page.found("quartz").isEmpty)
        #expect(page.found("   ").map(\.id) == ["atlas", "harbor-ledger", "juniper", "İstanbul"])
        // The maintainers' ask on the change: the same words find the same projects as on the computer, which lowercases
        // "İ" to an "i" and a combining dot and still finds it by "i".
        #expect(page.found("i").map(\.id).contains("İstanbul"))
    }

    /// An older computer, and a list short enough to read at a glance, send no search: words left from before hide nothing.
    @Test func aPageWithNoSearchShowsEveryRow() throws {
        #expect(try page(searchable: false).found("hbl").map(\.id) == ["atlas", "harbor-ledger", "juniper", "İstanbul"])
    }
}
