/// Which of the computer's pushes a click's answer went ahead of are still on their way (`answers-between-parts`): the
/// answer comes between the parts of a longer list, so the list showing what the click did may land long after it.
/// Android's `PhonePassed` keeps the same rules.
struct PhonePassed: Sendable {
    /// The newest push an answer went ahead of.
    private var newest = 0
    /// The newest push that landed.
    private var landed = 0
    /// A reload's card list, which holds what every push before it did, has not landed.
    private var reading = false

    /// Whether what a press changed may still be on its way.
    var behind: Bool { reading || newest > landed }

    mutating func answered(after push: Int) { newest = max(newest, push) }

    /// `later` is the whole list that carries what this empty push replaced (`inf:replaced`).
    mutating func landed(_ push: Int, replacedBy later: Int?) {
        if let later, push <= newest { newest = max(newest, later) }
        landed = push
    }

    /// The computer's numbering starts over at `push`, and everything before it is read again.
    mutating func reloaded(at push: Int) { newest = 0; landed = push; reading = true }

    mutating func cardsRead() { reading = false }
}
