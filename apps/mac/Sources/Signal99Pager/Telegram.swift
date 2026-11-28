import Foundation

enum Telegram {
    static let maxLen = 40
    static let codes: Set<String> = ["911", "404", "200", "001"]

    /// `<CODE> <TEXT>` for menu rows, at most 40 chars. Nil if nothing valid remains.
    static func display(code: String, text: String) -> String? {
        guard codes.contains(code) else { return nil }
        let cleaned = text
            .uppercased()
            .replacingOccurrences(of: "[^A-Z0-9 \\-/:().]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let clipped = String(cleaned.prefix(36)).trimmingCharacters(in: .whitespaces)
        guard !clipped.isEmpty else { return nil }
        return String("\(code) \(clipped)".prefix(maxLen))
    }
}
