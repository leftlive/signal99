import CoreGraphics
import Testing
@testable import Signal99Pager

@Test func panelFlagsMatchSpike() {
    #expect(PagerPanelFlags.level.rawValue == 25)
    #expect(PagerPanelFlags.size.width == 340 && PagerPanelFlags.size.height == 230)
}

@MainActor @Test func consoleIsFixed1280x720() {
    #expect(ConsoleWindowController.contentSize == CGSize(width: 1280, height: 720))
    #expect(ConsoleWindowController.contentSize.width * 9 == ConsoleWindowController.contentSize.height * 16)
}

@MainActor @Test func pagerFitsVisibleScreenAfterRemovingOrRescalingDisplay() {
    let left = CGRect(x: -1280, y: 30, width: 1280, height: 750)
    let main = CGRect(x: 0, y: 70, width: 1440, height: 800)
    let saved = CGRect(x: -410, y: 540, width: 340, height: 230)
    #expect(PagerPanelController.visibleOrigin(saved, in: [left, main]) == saved.origin)
    #expect(PagerPanelController.visibleOrigin(saved, in: [main]) == CGPoint(x: 0, y: 540))
    let scaled = CGRect(x: -1024, y: 30, width: 1024, height: 610)
    #expect(PagerPanelController.visibleOrigin(saved, in: [scaled, main]) == CGPoint(x: -410, y: 410))
    #expect(PagerPanelController.visibleOrigin(saved, in: []) == nil)
}

@Test func danBoardDistinguishesAckFromLogAndUnknownFromEmpty() {
    #expect(DanBoard(alarm: .ok, ready: true, pending: 0, acked: 0).count == "0")
    #expect(DanBoard(alarm: .ok, ready: true, pending: 1, acked: 1).count == "1 / 1 ACK")
    #expect(DanBoard(alarm: .ok, ready: false).count == "—")
    let offline = DanBoard(alarm: .linkLost, ready: true, pending: 2, acked: 1)
    #expect(offline.heading == "LINK LOST")
    #expect(offline.count == "—")
}

@MainActor @Test func bundledReceiverEmbedsD1WithoutNetworkAssets() {
    let html = ReceiverLoader.placeholderHTML()
    #expect(html?.contains("data:image/png;base64,") == true)
    #expect(html?.contains("aspect-ratio: 1200 / 812") == true)
    #expect(html?.contains("data-testid=\"evidence\"") == true)
    #expect(html?.contains("PAGER_D1_CSS") == false)
}
