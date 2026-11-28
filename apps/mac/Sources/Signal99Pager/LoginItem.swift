import Foundation
import ServiceManagement

/// Launch at login is the real `SMAppService.mainApp` status, never a bool we keep (REQ-121).
enum LoginItem {
    static var status: SMAppService.Status { SMAppService.mainApp.status }

    /// Checked only when the service is actually enabled.
    static var isOn: Bool { status == .enabled }

    static func describe(_ s: SMAppService.Status) -> String {
        switch s {
        case .enabled: "enabled"
        case .notRegistered: "off"
        case .requiresApproval: "needs approval in System Settings"
        case .notFound: "unavailable (run from the .app bundle)"
        @unknown default: "unknown"
        }
    }

    /// Flip the registration. Failure is logged once; the checkbox re-reads the real status.
    @discardableResult
    static func toggle() -> String? {
        do {
            if isOn || status == .requiresApproval {
                try SMAppService.mainApp.unregister()
            } else {
                try SMAppService.mainApp.register()
            }
            return nil
        } catch {
            Log.line("login item change failed: \(error.localizedDescription)")
            return error.localizedDescription
        }
    }
}
