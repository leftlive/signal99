import Foundation

/// Spec 04 REQ-75 link guard, plus the channel scope for `/evidence/` (REQ-123).
/// Fails closed: anything unexpected returns nil and nothing is opened.
///
/// Item #23 review: `/evidence/` links must also be on the configured server
/// (localhost / 127.0.0.1 / ::1 count as one host, see ReceiverTrust.sameOrigin),
/// so a page can't point "evidence" at another server's path. Other http(s)
/// links (e.g. a PR URL) are still allowed and open in the default browser.
enum Evidence {
    static func allowedURL(_ raw: String, config: ReceiverConfig) -> URL? {
        guard !raw.isEmpty, raw.count <= 2048, let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              url.host != nil
        else { return nil }
        let segments = url.path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        if segments.contains("..") || segments.contains(".") { return nil }
        if segments.first == "evidence" {
            guard segments.count >= 2, segments[1] == config.channel,
                  let base = URL(string: config.serverBase),
                  ReceiverTrust.sameOrigin(url, base, loopbackEquivalent: true)
            else { return nil }
        }
        return url
    }
}
