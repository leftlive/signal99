import Foundation

/// Preferences shared by the status menu and app lifecycle.
enum Settings {
    static let serverKey = "signal99.serverBaseURL"
    static let channelKey = "signal99.channelId"
    static let showDanKey = "signal99.showDan"
    static var showDan: Bool {
        get { UserDefaults.standard.bool(forKey: showDanKey) }
        set { UserDefaults.standard.set(newValue, forKey: showDanKey) }
    }

    static let defaultServer = "http://127.0.0.1:8787"
    static let defaultChannel = "demo"

    static var serverBase: String {
        get { normalize(UserDefaults.standard.string(forKey: serverKey)) ?? defaultServer }
        set { UserDefaults.standard.set(normalize(newValue) ?? defaultServer, forKey: serverKey) }
    }

    static var channelId: String {
        get {
            let v = UserDefaults.standard.string(forKey: channelKey) ?? ""
            return v.isEmpty ? defaultChannel : v
        }
        set {
            let t = newValue.trimmingCharacters(in: .whitespaces)
            UserDefaults.standard.set(t.isEmpty ? defaultChannel : t, forKey: channelKey)
        }
    }

    /// http(s) URL with no trailing slash; nil if unusable.
    static func normalize(_ raw: String?) -> String? {
        guard var s = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        while s.hasSuffix("/") { s.removeLast() }
        guard let u = URL(string: s), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https", u.host != nil else { return nil }
        return s
    }

    static func pagerURL(base: String, channel: String) -> URL? {
        var c = URLComponents(string: base + "/pager")
        c?.queryItems = [URLQueryItem(name: "ch", value: channel)]
        return c?.url
    }

    static func consoleURL(base: String, channel: String) -> URL? {
        var c = URLComponents(string: base + "/")
        c?.queryItems = [URLQueryItem(name: "channel", value: channel), URLQueryItem(name: "console", value: "1")]
        return c?.url
    }
}
