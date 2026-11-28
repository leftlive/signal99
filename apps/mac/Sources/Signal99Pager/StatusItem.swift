import AppKit

/// Menu extra: title colour/strikethrough only for now (REQ-112).
@MainActor
final class StatusItemController: NSObject, NSMenuDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)

    /// Provided by the app: current pending pages, and the extra menu sections.
    var pending: () -> [PageRecord] = { [] }
    var openEvidence: (String) -> Void = { _ in }
    var extraItems: () -> [NSMenuItem] = { [] }

    override init() {
        super.init()
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
    }

    /// Rebuilt on every open, so ages are fresh.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let now = Date()
        let list = pending()
        if list.isEmpty {
            let empty = NSMenuItem(title: PendingMenu.emptyTitle, action: nil, keyEquivalent: "")
            empty.isEnabled = false
            menu.addItem(empty)
        }
        for p in list {
            let row = NSMenuItem(title: PendingMenu.title(for: p, now: now), action: nil, keyEquivalent: "")
            row.attributedTitle = NSAttributedString(string: row.title, attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular),
            ])
            if let link = p.link {
                row.action = #selector(openRow(_:))
                row.target = self
                row.representedObject = link
            } else {
                row.isEnabled = false  // listed, but nothing to open
            }
            menu.addItem(row)
        }
        menu.addItem(.separator())
        extraItems().forEach { menu.addItem($0) }
    }

    @objc private func openRow(_ sender: NSMenuItem) {
        if let link = sender.representedObject as? String { openEvidence(link) }
    }

    static func color(for status: MenuStatus) -> NSColor {
        switch status {
        case .red: NSColor(srgbRed: 0xEF / 255, green: 0x44 / 255, blue: 0x44 / 255, alpha: 1)   // --alert-911
        case .amber: NSColor(srgbRed: 0xF5 / 255, green: 0x9E / 255, blue: 0x0B / 255, alpha: 1) // --lcd-amber-on
        case .grey, .struck: NSColor(srgbRed: 0x6B / 255, green: 0x72 / 255, blue: 0x80 / 255, alpha: 1) // --muted
        }
    }

    static func attributedTitle(status: MenuStatus, pending: Int) -> NSAttributedString {
        let text = pending > 0 ? "S99 \(pending)" : "S99"
        var attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 12, weight: .medium),
            .foregroundColor: color(for: status),
        ]
        if status == .struck {
            attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        return NSAttributedString(string: text, attributes: attrs)
    }

    func update(status: MenuStatus, pending: Int) {
        item.button?.attributedTitle = Self.attributedTitle(status: status, pending: pending)
    }
}

/// Rows of the pending section (REQ-113). Pure so it can be tested.
enum PendingMenu {
    static let emptyTitle = "No pending pages"

    static func age(_ interval: TimeInterval) -> String {
        let s = max(0, Int(interval))
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m" }
        return "\(s / 3600)h"
    }

    static func title(for p: PageRecord, now: Date) -> String {
        let t = Telegram.display(code: p.code, text: p.text) ?? p.code
        let local = p.synced ? "" : "  (\(p.state == .resolved ? "logged" : "acked") locally, not synced)"
        return "\(t)  \(age(now.timeIntervalSince(p.receivedAt)))\(local)"
    }
}
