/// Got it on every merge note (issue #3258), the Mac's `gotItAll.ts` and `notesToGotIt`: one press for the notes about
/// merged work that need nothing but a Got it.
public enum PhoneGotItAll {
    /// Whether the press may take this card: a live note the computer marked as about merged work with nothing in its
    /// thread (`NoteDone.together`, src/shared/cardLeave.ts). A computer older than the mark sends none, so its notes are
    /// left alone.
    public static func takes(_ card: PhoneCard) -> Bool {
        card.actions.isEmpty && !card.isPast && card.value["ended"] == .null
            && card.awaiting == nil && card.sentBackAt == nil
            && card.value["noteDone"]["together"] == .bool(true)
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
