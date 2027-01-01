import Foundation
import Testing
@testable import InfinitaryKit

/// #1196: each device keeps its own choice to hide the first mate's figure, and starts from the computer's.
@Suite struct PhoneHomeFigureTests {
    @Test func startsFromTheComputersChoiceOnceAndKeepsItsOwn() throws {
        let suite = "PhoneHomeFigureTests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(PhoneHomeFigure.seed(heard: nil, in: defaults) == nil)
        #expect(PhoneHomeFigure.saved(in: defaults) == nil)
        #expect(PhoneHomeFigure.seed(heard: false, in: defaults) == false)
        #expect(PhoneHomeFigure.seed(heard: true, in: defaults) == false)
        PhoneHomeFigure.save(true, in: defaults)
        #expect(PhoneHomeFigure.seed(heard: false, in: defaults) == true)
    }

    @Test func drawsTheFigureUntilAChoiceSaysOtherwise() {
        #expect(PhoneHomeFigure.drawn(saved: nil, heard: nil))
        #expect(!PhoneHomeFigure.drawn(saved: nil, heard: false))
        #expect(PhoneHomeFigure.drawn(saved: true, heard: false))
        #expect(!PhoneHomeFigure.drawn(saved: false, heard: true))
    }
}
