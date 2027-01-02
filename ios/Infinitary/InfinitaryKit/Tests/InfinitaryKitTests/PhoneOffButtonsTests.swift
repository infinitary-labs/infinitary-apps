import Foundation
import Testing
@testable import InfinitaryKit

/// A plan card's four buttons and the ones the computer marks off (docs/ios.md, "A dimmed button"), on the saved card
/// Android's `PhoneOffButtonsTest` reads too.
@Suite struct PhoneOffButtonsTests {
    private func saved(_ name: String) throws -> PhoneCard {
        let url = try #require(Bundle.module.url(forResource: "PhonePlanCards", withExtension: "json", subdirectory: "Fixtures"))
        return try PhoneCard(try JSONDecoder().decode(PhoneJSON.self, from: Data(contentsOf: url))[name])
    }

    @Test(arguments: [("ready", "Approve and build"), ("critiquing", "Approve and build"), ("steps", "Start the next step")])
    func everyPlanCardDrawsTheFourButtonsInOrder(_ name: String, _ approval: String) throws {
        let card = try saved(name)
        #expect(PhoneSwipeDecision.footerOrder(of: card).map { card.label(of: $0) } == ["Save and defer", "Abandon", "Critique", approval])
    }

    @Test func aButtonSaysWhyItIsOffAndOneLeftOnSaysNothing() throws {
        func words(_ name: String) throws -> [String?] { try saved(name).actions.flatMap { [PhoneOffButton.words($0), PhoneOffButton.menuWords($0)] } }
        #expect(try words("ready") == [nil, nil, nil, nil, nil, nil, nil, nil])
        #expect(try words("critiquing") == [nil, nil, nil, nil, "A critique is running. This card comes back with what it finds.", nil, nil, nil])
        #expect(try words("steps") == [nil, nil, nil, nil, nil, nil, nil, "This starts no crewmate, so there is nothing to set."])
    }

    /// The rule: a throw presses the approval or offers Save and defer and Abandon, whatever else is off, and never a button
    /// that is off. Every mix of no reason, a known one and one a later computer may send, on each button and the arrow.
    @Test func noThrowReachesAButtonThatIsOff() throws {
        let card = try saved("ready")
        let ids = ["save-and-defer", "abandon", "critique", "approve"]
        let reasons: [String?] = [nil, "critique-running", "a-later-reason"]
        var cases = 0
        for mix in 0..<81 {
            let off = [mix % 3, mix / 3 % 3, mix / 9 % 3, mix / 27].map { reasons[$0] }
            for menuOff in [nil, "no-crewmate", "a-later-reason"] {
                guard case .object(var value) = card.value else { Issue.record("No card"); return }
                value["actions"] = .array(try zip(card.actions, off).map { action, reason in
                    guard case .object(var fields) = action else { throw CancellationError() }
                    fields["off"] = reason.map { .string($0) }
                    if fields["id"]?.text == "approve" { fields["menuOff"] = menuOff.map { .string($0) } }
                    return .object(fields)
                })
                let mixed = try PhoneCard(.object(value))
                let on = Set(zip(ids, off).filter { $1 != "critique-running" }.map(\.0))
                let others = ["save-and-defer", "abandon"].filter(on.contains)
                #expect(reached(mixed, .towardMain) == (on.contains("approve") ? ["approve"] : []), "off: \(off), arrow: \(menuOff ?? "on")")
                #expect(reached(mixed, .towardOther) == others, "off: \(off), arrow: \(menuOff ?? "on")")
                cases += 1
            }
        }
        #expect(cases == 243)
    }

    /// The buttons a throw presses or offers in its menu; none where the card only says it takes a tap.
    private func reached(_ card: PhoneCard, _ side: PhoneSwipeSide) -> [String]? {
        switch PhoneSwipeDecision.resolve(card, side: side, state: PhoneSwipeCardState()) {
        case .pressAction(let action): [action["id"].text ?? ""]
        case .openMenu(let rows): rows.map(\.id)
        case .resist(.takesATap): []
        default: nil
        }
    }
}
