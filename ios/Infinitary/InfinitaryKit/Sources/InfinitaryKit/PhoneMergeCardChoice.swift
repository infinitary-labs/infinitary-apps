import Foundation

/// Typed facts about a merge card's choices that change how the phone sends them: Show when up to date and a merge
/// card's Discard leave the card open on the computer (it is put aside, or asks for a fresh confirmation), so the phone
/// neither predicts a close nor clears the card's draft for them.
public enum PhoneMergeCardChoice {
    /// The host's Show when up to date choice: a `keep-delivery` host operation whose merge-card argument is a deferral.
    public static func isDeferral(_ action: PhoneJSON) -> Bool {
        let effect = action["effect"]
        let arg = effect["arg"].text ?? ""
        let prefix = "merge-card:"
        guard effect["kind"].text == "host", effect["op"].text == "keep-delivery", arg.hasPrefix(prefix),
              let data = String(arg.dropFirst(prefix.count)).data(using: .utf8),
              let op = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return op["kind"] as? String == "defer"
    }

    public static func isDiscard(_ action: PhoneJSON) -> Bool {
        action["effect"]["kind"].text == "settle" && action["effect"]["mode"].text == "discard"
    }

    /// A merge card, or a held one from a computer that predates the confirmation, whose held Merge it drew only in
    /// its body.
    public static func isMergeCard(_ card: PhoneCard, confirmsDiscard: Bool) -> Bool {
        let legacyHeld = !confirmsDiscard && card.body.contains("<p class=\"inf-panel\" data-inf-merge-held=\"")
        return legacyHeld || card.actions.contains { $0["effect"]["kind"].text == "merge" || isDeferral($0) }
    }

    /// A computer that does not confirm a merge card's Discard would settle it at once, so the phone refuses to send it.
    public static func needsNewerComputer(_ action: PhoneJSON, on card: PhoneCard, confirmsDiscard: Bool) -> Bool {
        !confirmsDiscard && isDiscard(action) && isMergeCard(card, confirmsDiscard: confirmsDiscard)
    }

    /// The computer keeps the card open for this choice: the phone sends it from the card's own button path, without a
    /// deck throw, a predicted close or a cleared draft.
    public static func staysOpen(_ action: PhoneJSON, on card: PhoneCard, confirmsDiscard: Bool) -> Bool {
        isDeferral(action) || (isDiscard(action) && isMergeCard(card, confirmsDiscard: confirmsDiscard))
    }
}
