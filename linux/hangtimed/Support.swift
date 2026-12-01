import Foundation

/// The macOS app defines this next to its settings (SwiftUI); the daemon only needs the values.
enum HistorySourcePreference: String, CaseIterable {
    case automatic, t3code, cliLogs
}

enum CLIState: Equatable {
    case unknown, installed(version: String?), missing
    var isInstalled: Bool { if case .installed = self { true } else { false } }
}

/// Newline-delimited JSON on stdout: the only channel to the GNOME Shell extension.
enum Output {
    private static let lock = NSLock()

    static func send(_ obj: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(obj),
              var data = try? JSONSerialization.data(withJSONObject: obj) else {
            log("dropping a message that isn't valid JSON")
            return
        }
        data.append(0x0A)
        lock.lock()
        FileHandle.standardOutput.write(data)
        lock.unlock()
    }

    /// Diagnostics go to stderr, which GNOME Shell forwards to the journal (`journalctl --user -f`).
    static func log(_ message: String) {
        FileHandle.standardError.write(Data("hangtimed: \(message)\n".utf8))
    }
}

/// Values the shared provider code keeps in `UserDefaults.standard` (Claude's backoff and probe state, armed
/// notifications, the T3 Code session). On Linux they're persisted to `$XDG_STATE_HOME/hangtime/defaults.plist`
/// ourselves, so a restarted daemon (log out, screen lock, extension update) keeps honoring Anthropic's rate limits.
enum DefaultsStore {
    static let keys = [
        "claude.retryAfter", "claude.429strikes", "claude.probe", "claude.probeAttemptAt", "claude.fableSkipUntil",
        "armedResetAlertsV2", "lowAlerted", "t3SessionID", "t3AccessRevoked",
    ]

    private static var url: URL {
        let env = ProcessInfo.processInfo.environment
        let base = env["XDG_STATE_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/state")
        return base.appendingPathComponent("hangtime/defaults.plist")
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var lastWritten: Data?
    /// Off in demo mode, so made-up numbers never arm real alerts or touch Claude's backoff state.
    nonisolated(unsafe) static var enabled = true

    static func load() {
        #if os(Linux)
        guard enabled, let data = try? Data(contentsOf: url),
              let dict = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { return }
        for key in keys {
            if let v = dict[key] { UserDefaults.standard.set(v, forKey: key) }
        }
        lock.lock(); lastWritten = data; lock.unlock()
        #endif
    }

    static func save() {
        #if os(Linux)
        guard enabled else { return }
        var dict: [String: Any] = [:]
        for key in keys {
            if let v = UserDefaults.standard.object(forKey: key) { dict[key] = v }
        }
        guard let data = try? PropertyListSerialization.data(fromPropertyList: dict, format: .xml, options: 0) else { return }
        lock.lock(); defer { lock.unlock() }
        guard data != lastWritten else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if (try? data.write(to: url, options: .atomic)) != nil { lastWritten = data }
        #endif
    }
}

extension Optional {
    /// For building JSON: nil becomes NSNull so the key is still present.
    var json: Any { map { $0 as Any } ?? NSNull() }
}

extension Date {
    var unix: Double { timeIntervalSince1970 }
}
