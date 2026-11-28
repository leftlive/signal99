import Foundation

/// Ids and decisions only. Never log signal content (architecture-guards).
enum Log {
    static func line(_ message: String) {
        FileHandle.standardError.write(Data("[s99] \(message)\n".utf8))
    }
}
