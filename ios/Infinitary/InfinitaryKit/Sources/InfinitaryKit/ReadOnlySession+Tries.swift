import Foundation

/// A Try again on a message older than the last turn's two: only a page of the conversation says what became of it, so one
/// the computer answered, or whose answer was lost, is read back to there (`readTries` in
/// src/renderer/src/app/predictedCards.ts).
extension ReadOnlySession {
    /// The messages such a Try again waits on. One still being sent is not read for: its answer comes first.
    private var triesPastTurn: Set<String> {
        Set(ledger.intents.compactMap { $0.state == .sent ? nil : $0.triedAsk }.filter { syncedTurn?.holds($0) != true })
    }

    /// Reads back to them. An open Conversation reads its own rounds first, so a message it still holds as interrupted
    /// never shows so again in between.
    func readTries() {
        guard !triesPastTurn.isEmpty else { return }
        if conversationsOpen > 0 { conversationRevision += 1; return }
        Task { [weak self] in
            await self?.stripReading?.value
            guard let rounds = try? await self?.triedRounds(), !rounds.isEmpty else { return }
            self?.heard(rounds)
        }
    }

    /// Their rounds as the computer holds them now, whatever project the conversation is read for.
    public func triedRounds() async throws -> [PhoneConversationRound] {
        var sought = triesPastTurn, found: [PhoneConversationRound] = [], before: PhoneConversationRound?
        while !sought.isEmpty {
            let page = try await readConversation(before: before, limit: PhoneConversation.pageMost, projectId: nil)
            found += page.rounds.filter { $0.askId.map(sought.contains) == true }
            sought.subtract(page.rounds.compactMap(\.askId))
            guard page.more, let oldest = page.rounds.last else { break }
            before = oldest
        }
        return found
    }

    /// Settles each Try again on the rounds just read, once the screen that read them holds them.
    public func heard(_ rounds: [PhoneConversationRound]) {
        if drawnIntents.contains(where: { $0.triedAsk != nil }) { saw(.page(rounds)) }
    }

    public func conversationOpened() { conversationsOpen += 1 }
    /// A Try again the Conversation left waiting is read for here instead.
    public func conversationClosed() {
        conversationsOpen = max(0, conversationsOpen - 1)
        if conversationsOpen == 0 { readTries() }
    }
}
