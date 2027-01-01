import Foundation

/// What waits in a card's reply field on one page of another screen, as the first mate's computer names it in the
/// card's draft (docs/card-authoring.md, "Files that wait elsewhere"; `WaitingElsewhere` in src/shared/filesWaiting.ts).
public struct PhoneWaitingElsewhere: Equatable, Sendable {
    /// The id the page gave itself as it loaded.
    public var page: String
    /// The paired device or browser that holds them; nil for the first mate's own computer.
    public var device: String?
    public var name: String
    public var pictures: Int
    public var files: Int
    /// When the device was last in reach, in ms; nil while it is in reach now.
    public var heardAt: Double?

    /// An entry as the computer sent it; nil for anything else in its place.
    public init?(_ value: PhoneJSON) {
        guard let page = value["page"].text, let name = value["name"].text,
              let pictures = value["pictures"].numeric, let files = value["files"].numeric,
              value["device"] == .null || value["device"].text != nil else { return nil }
        self.page = page; device = value["device"].text; self.name = name
        self.pictures = Int(pictures); self.files = Int(files); heardAt = value["heardAt"].numeric
    }
}

/// One device's line above a card's field: its words, and whether files alone wait there.
public struct PhoneWaitingLine: Equatable, Sendable {
    public let words: String
    public let filesOnly: Bool

    /// The computer's `waitingElsewhereLines`: one line per device where something waits, the last ending with what an
    /// answer from here leaves behind. The phone is one page of its own device, so whatever its `own` device holds is in
    /// this field already, or went with an earlier run of the app, and gets no line.
    public static func lines(_ waiting: [PhoneWaitingElsewhere], own: String, now: Date = Date()) -> [PhoneWaitingLine] {
        var devices: [PhoneWaitingElsewhere] = []
        for one in waiting where one.device != own {
            if let at = devices.firstIndex(where: { $0.device == one.device }) {
                devices[at].pictures += one.pictures; devices[at].files += one.files
            } else { devices.append(one) }
        }
        devices.removeAll { $0.pictures + $0.files == 0 }
        return devices.enumerated().map { index, one in
            let count = one.pictures + one.files
            let items = PhoneFormats.list((one.pictures > 0 ? [PhoneMessages.cardCarriedPictures(count: one.pictures)] : [])
                + (one.files > 0 ? [PhoneMessages.cardFilesAll(count: one.files)] : []))
            let line = one.heardAt.map {
                PhoneMessages.cardFilesWaitedOn(count: count, device: one.name, items: items,
                                                when: PhoneFormats.since(Date(timeIntervalSince1970: $0 / 1000), now: now))
            } ?? PhoneMessages.cardFilesWaitOn(count: count, device: one.name, items: items)
            let all = devices.reduce(0) { $0 + $1.pictures + $1.files }
            let words = index < devices.count - 1 ? line
                : PhoneMessages.cardFilesWaitLast(line: line, without: PhoneMessages.cardFilesWaitWithout(count: all))
            return PhoneWaitingLine(words: words, filesOnly: one.pictures == 0)
        }
    }
}

/// Tells the first mate's computer how many photos wait in each card's field on this phone, whole each time
/// (`inf:cards:waiting`): at every welcome, an empty list included, and again when a count changes, or when a card that
/// holds some opens anew or ends, since the computer drops what waits for a card with the card's opening. Only counts
/// go: a photo stays here until the captain sends it.
@MainActor final class PhonePhotosWaiting {
    /// This run of the app: what an earlier run held went with it.
    private let page = UUID().uuidString
    private let send: @MainActor ([PhoneJSON]) async throws -> Void
    private let canSend: @MainActor () -> Bool
    private struct Held: Equatable { let card: String, pictures: Int, opening: String }
    private var counts: [String: Int] = [:]
    /// The cards last said, each with its count and opening.
    private var told: [Held] = []
    private(set) var sending = false
    private var again = false

    init(send: @escaping @MainActor ([PhoneJSON]) async throws -> Void, canSend: @escaping @MainActor () -> Bool) {
        self.send = send; self.canSend = canSend
    }

    /// The photos in every card's field, as they now stand.
    func holds(_ counts: [String: Int], openings: [String: String]) {
        self.counts = counts
        look(openings)
    }

    /// Says the list when it, or an opening it was said for, changed since it was last said.
    func look(_ openings: [String: String]) {
        if held(openings) != told { tell(openings) }
    }

    /// Says the list as it stands: a new connection knows nothing the last one was told.
    func tell(_ openings: [String: String]) {
        // Out of reach, or to a computer that does not know the request: the next welcome says it.
        guard canSend() else { return }
        told = held(openings)
        if sending { again = true; return }
        sending = true
        Task {
            repeat {
                again = false
                // A refused list misses nothing here: the other screens show no line, as before.
                if canSend() { try? await send(list()) }
            } while again
            sending = false
        }
    }

    private func held(_ openings: [String: String]) -> [Held] {
        counts.sorted { $0.key < $1.key }.compactMap { card, pictures in
            openings[card].flatMap { pictures > 0 ? Held(card: card, pictures: pictures, opening: $0) : nil }
        }
    }

    private func list() -> [PhoneJSON] {
        told.isEmpty ? [] : [.object(["page": .string(page), "cards": .array(told.map {
            .object(["card": .string($0.card), "pictures": .number(Double($0.pictures)), "files": .number(0)])
        })])]
    }
}
