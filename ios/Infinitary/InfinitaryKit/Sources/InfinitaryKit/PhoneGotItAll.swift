/// Got it on every note (issue #3258), the Mac's `gotItAll.ts` and `notesToGotIt`: one press for the notes that need nothing
/// but a Got it.
public enum PhoneGotItAll {
    /// The catalog's name for Got it, which the computer saves beside a note's button.
    static let gotIt = "cardGotIt"

    /// Whether the press may take this card: a live note whose one button is Got it, its author owing no answer. The
    /// button's saved words tell Got it from Done, since a saved answer another card keeps open also closes no task. A
    /// button that carries no such words, from a computer older than them, is left alone.
    public static func takes(_ card: PhoneCard) -> Bool {
        let done = card.value["noteDone"]
        return card.actions.isEmpty && !card.isPast && card.value["ended"] == .null
            && card.awaiting == nil && card.sentBackAt == nil
            && done["closesTask"] == .bool(false) && done["said"]["label"]["m"].text == gotIt
    }
}

extension ReadOnlySession {
    /// The notes the press takes now: shown on Home or put aside, within the project focus, with nothing unsent on this
    /// phone and no reply on its way. None while the phone cannot make changes.
    public var notesToGotIt: [PhoneCard] {
        guard canChange else { return [] }
        let replying = Set(ledger.intents.compactMap { intent in
            if case .reply(let card, _, _) = intent.kind { card } else { nil }
        })
        return PhoneConversation.waiting(cards, focus: projectFocus, board: board).filter {
            PhoneGotItAll.takes($0) && !replying.contains($0.id) && !cardDrafts.unsent($0.id)
        }
    }
}
