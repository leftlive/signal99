import AppKit

@main
@MainActor
enum Signal99PagerMain {
    static func main() {
        noteInstallLaunch(UserDefaults.standard.string(forKey: "signal99.installAttempt"))
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }

    static func noteInstallLaunch(_ attempt: String?) {
        guard let attempt else { return }
        UserDefaults.standard.set(attempt, forKey: "signal99.startedInstallAttempt")
        CFPreferencesAppSynchronize(kCFPreferencesCurrentApplication)
    }
}
