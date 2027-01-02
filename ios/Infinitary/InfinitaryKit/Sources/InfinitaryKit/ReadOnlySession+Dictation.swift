import Foundation

/// The phone's spoken words over the paired connection. A piece stays unanswered until its words are written, through the
/// model's first download too, so it is never a home that stopped answering.
extension ReadOnlySession: PhoneDictationLink {
    /// Whether the message boxes and a card's reply offer the microphone now; one field listens at a time.
    public var offersDictation: Bool { dictation.view.offered && takesSpeech && dictation.listening == nil }
    public var takesSpeech: Bool { canChange && contact == "in-reach" && !isSample }
    /// A call or a listening field has the phone's sound now, for a card's clip or recording to ask as it plays.
    public var soundTaken: @MainActor () -> Bool {
        { [call, dictation] in call.on || dictation.listening != nil }
    }

    public func startDictation() async throws {
        if let view = PhoneDictationView.read(try await request(.phoneDictationStart, as: PhoneJSON.self, waits: false)) { dictation.heard(view) }
    }
    public func writeSpeech(_ pcm: Data) async throws -> PhoneDictationAnswer {
        let answer = try await request(.phoneDictationPiece, args: [["pcm": pcm.base64EncodedString()]], as: PhoneJSON.self, waits: false)
        return PhoneDictationAnswer.read(answer) ?? .failed(.failed)
    }

    /// A card's reply and its queued notes are its draft's, which outlasts the card's own view; a card that is gone has no
    /// field left.
    public func spokenPlace(_ field: PhoneSpokenField) -> PhoneDictation.Place? {
        guard let card = field.card, cards.contains(where: { $0.id == card && !$0.isPast }) else { return nil }
        let reply = PhoneDictation.Place(read: { [cardDrafts] in cardDrafts?.words[card] ?? "" }, write: { [cardDrafts] in cardDrafts?.type(card, words: $0) })
        guard case .note = field else { return reply }
        guard (cardDrafts.notes[card] ?? []).contains(where: { PhoneSpokenField.note($0, on: card) == field }) else { return reply }
        return PhoneDictation.Place(read: { [cardDrafts] in
            (cardDrafts?.notes[card] ?? []).first { PhoneSpokenField.note($0, on: card) == field }?["comment"].text ?? ""
        }, write: { [cardDrafts] words in
            cardDrafts?.note(card, notes: (cardDrafts?.notes[card] ?? []).map { note in
                guard case .object(var fields) = note, PhoneSpokenField.note(note, on: card) == field else { return note }
                fields["comment"] = .string(words)
                return .object(fields)
            })
        })
    }
}
