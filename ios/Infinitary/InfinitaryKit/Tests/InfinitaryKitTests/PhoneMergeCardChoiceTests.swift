import Foundation
import Testing
@testable import InfinitaryKit

/// Issue #467: a merge card behind its change offers Show when up to date in Merge's place, and its Discard asks for a
/// fresh confirmation. Neither closes the card on the computer, so the phone must not throw it off the deck or clear its
/// draft, and must not send Discard to a computer that would settle it at once.
@Suite struct PhoneMergeCardChoiceTests {
    private func card(body: String = "<p>Story</p>", actions: [PhoneJSON]) throws -> PhoneCard {
        try PhoneCard(.object([
            "id": .string("card-1"), "title": .string("Merge"), "author": .string("crewmate"),
            "body": .string(body), "actions": .array(actions),
        ]))
    }

    private func action(_ id: String, _ effect: [String: PhoneJSON], default isDefault: Bool = false) -> PhoneJSON {
        var obj: [String: PhoneJSON] = ["id": .string(id), "label": .string(id), "effect": .object(effect)]
        if isDefault { obj["default"] = .bool(true) }
        return .object(obj)
    }

    // The host's own effects, as `mergeCardEffect` and a discard settle write them.
    private var showWhenUpToDate: PhoneJSON {
        action("merge", ["kind": .string("host"), "op": .string("keep-delivery"),
                         "arg": .string("merge-card:{\"kind\":\"defer\"}")], default: true)
    }
    private var confirmDiscard: PhoneJSON {
        action("confirm", ["kind": .string("host"), "op": .string("keep-delivery"),
                           "arg": .string("merge-card:{\"kind\":\"confirm\",\"binding\":\"b-1\"}")])
    }
    private var discard: PhoneJSON { action("discard", ["kind": .string("settle"), "mode": .string("discard")]) }
    private var merge: PhoneJSON { action("merge", ["kind": .string("merge"), "after": .string("close")], default: true) }

    @Test func showWhenUpToDateStaysOpenAndAConfirmationDoesNot() throws {
        let held = try card(actions: [discard, showWhenUpToDate])
        #expect(PhoneMergeCardChoice.staysOpen(showWhenUpToDate, on: held, confirmsDiscard: true))
        #expect(!PhoneMergeCardChoice.staysOpen(confirmDiscard, on: try card(actions: [confirmDiscard]), confirmsDiscard: true))
    }

    @Test func aMergeCardsDiscardStaysOpenAndAnotherCardsDiscardCloses() throws {
        #expect(PhoneMergeCardChoice.staysOpen(discard, on: try card(actions: [discard, merge]), confirmsDiscard: true))
        #expect(PhoneMergeCardChoice.staysOpen(discard, on: try card(actions: [discard, showWhenUpToDate]), confirmsDiscard: true))
        let plain = action("approve", ["kind": .string("host"), "op": .string("keep-delivery"), "arg": .string("plan")])
        #expect(!PhoneMergeCardChoice.staysOpen(discard, on: try card(actions: [discard, plain]), confirmsDiscard: true))
    }

    @Test func aComputerWithoutTheConfirmationIsNotSentAMergeCardsDiscard() throws {
        let legacyHeld = try card(body: "<p class=\"inf-panel\" data-inf-merge-held=\"newer-version\">Held</p>", actions: [discard])
        #expect(PhoneMergeCardChoice.needsNewerComputer(discard, on: legacyHeld, confirmsDiscard: false))
        #expect(PhoneMergeCardChoice.needsNewerComputer(discard, on: try card(actions: [discard, merge]), confirmsDiscard: false))
        #expect(!PhoneMergeCardChoice.needsNewerComputer(discard, on: try card(actions: [discard, merge]), confirmsDiscard: true))
    }
}
