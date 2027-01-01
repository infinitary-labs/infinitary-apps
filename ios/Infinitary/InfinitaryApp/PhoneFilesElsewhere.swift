import InfinitaryKit
import SwiftUI

/// What waits for the card on other screens, above its field (docs/card-authoring.md, "Files that wait elsewhere"): one
/// quiet line for each device that holds something, in the computer's words. It is information, never a control, and no
/// press waits on it.
struct PhoneFilesElsewhere: View {
    let waiting: [PhoneWaitingElsewhere]
    /// This phone's own device, whose photos are in the field itself.
    let own: String

    var body: some View {
        let waiting = waiting.filter { $0.device != own }
        // A device out of reach says the time it was last heard today, and the day too once that day is over.
        if waiting.contains(where: { $0.heardAt != nil }) {
            TimelineView(.periodic(from: .now, by: 60)) { lines(waiting, now: $0.date) }
        } else if !waiting.isEmpty { lines(waiting, now: Date()) }
    }

    private func lines(_ waiting: [PhoneWaitingElsewhere], now: Date) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(PhoneWaitingLine.lines(waiting, own: own, now: now).enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: line.filesOnly ? "doc" : "photo").font(.system(size: 12)).frame(width: 14).accessibilityHidden(true)
                    Text(line.words).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("files-elsewhere")
                }
            }
        }
        .font(PhoneFont.caption).foregroundStyle(PhoneTheme.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
