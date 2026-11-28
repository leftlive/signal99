#!/usr/bin/env swift
import CoreGraphics
import Foundation

let opts = CGWindowListOption(arrayLiteral: .optionOnScreenOnly, .excludeDesktopElements)
guard let info = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else {
    fputs("no window list\n", stderr)
    exit(1)
}

for win in info {
    let owner = win[kCGWindowOwnerName as String] as? String ?? ""
    let name = win[kCGWindowName as String] as? String ?? ""
    let layer = win[kCGWindowLayer as String] as? Int ?? -1
    let pid = win[kCGWindowOwnerPID as String] as? Int ?? 0
    let number = win[kCGWindowNumber as String] as? Int ?? 0
    let bounds = win[kCGWindowBounds as String] as? [String: Any]
    let interesting =
        owner.localizedCaseInsensitiveContains("signal")
        || owner.localizedCaseInsensitiveContains("pager")
        || owner.localizedCaseInsensitiveContains("probe")
        || owner.localizedCaseInsensitiveContains("S99")
        || name.localizedCaseInsensitiveContains("signal")
        || name.localizedCaseInsensitiveContains("pager")
        || name.localizedCaseInsensitiveContains("probe")
    if interesting {
        print("id=\(number) owner=\(owner) pid=\(pid) layer=\(layer) name=\(name) bounds=\(bounds ?? [:])")
    }
}
