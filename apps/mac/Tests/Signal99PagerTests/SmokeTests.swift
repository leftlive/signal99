import CoreGraphics
import Testing
@testable import Signal99Pager

@Test func panelFlagsMatchSpike() {
    #expect(PagerPanelFlags.level.rawValue == 25)
    #expect(PagerPanelFlags.size.width == 320 && PagerPanelFlags.size.height == 220)
}

@MainActor @Test func consoleIsFixed1280x720() {
    #expect(ConsoleWindowController.contentSize == CGSize(width: 1280, height: 720))
    #expect(ConsoleWindowController.contentSize.width * 9 == ConsoleWindowController.contentSize.height * 16)
}
