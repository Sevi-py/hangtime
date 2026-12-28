import Foundation

/// Reads / writes the snapshot shared between the menu bar app and the widget extension.
public enum SharedStore {
    public static var appGroupID: String {
        (Bundle.main.object(forInfoDictionaryKey: "AppGroupIdentifier") as? String) ?? "app.hangtime.shared"
    }

    public static var containerURL: URL {
        #if os(Linux)
        // Linux: `$XDG_DATA_HOME/hangtime` (~/.local/share/hangtime), readable by scripts and other panels.
        let env = ProcessInfo.processInfo.environment
        let data = env["XDG_DATA_HOME"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/share")
        let dir = data.appendingPathComponent("hangtime", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
        #else
        if let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupID) {
            return url
        }
        // Fallback (unsigned debug builds): Application Support.
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Hangtime", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
        #endif
    }

    public static var stateURL: URL { containerURL.appendingPathComponent("state.json") }

    /// Group defaults let widgets read display preferences set in the app.
    public static var defaults: UserDefaults { UserDefaults(suiteName: appGroupID) ?? .standard }

    public static func load() -> SharedState? {
        guard let data = try? Data(contentsOf: stateURL) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return try? decoder.decode(SharedState.self, from: data)
    }

    public static func save(_ state: SharedState) {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        guard let data = try? encoder.encode(state) else { return }
        try? data.write(to: stateURL, options: .atomic)
        #if !os(Linux)
        saveLimits(state)
        #endif
    }

    #if !os(Linux)
    /// macOS keeps other processes (e.g. launch agents) out of the app group container, so scripts get the bare
    /// limits and the plan here: no account, notes or history. On Linux `state.json` itself is readable.
    public static var limitsURL: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("app.hangtime/limits.json")
    }

    private struct Limits: Encodable {
        struct Provider: Encodable {
            var provider: ProviderID
            /// False when signed out or when the last refresh failed; the windows are then the last known ones.
            var ok: Bool
            /// As the provider names it, e.g. "max_5x", "prolite" or "free". Nil when unknown or signed out.
            var plan: String?
            var readAt: Date
            var windows: [Window]
        }

        struct Window: Encodable {
            var id: String
            var kind: WindowKind
            var scope: String?
            var usedFraction: Double
            var resetsAt: Date?
            var duration: TimeInterval?
            var isStale: Bool
        }

        var updatedAt: Date
        var providers: [Provider]
    }

    private static func saveLimits(_ state: SharedState) {
        let providers = state.visibleSnapshots.map { s in
            Limits.Provider(provider: s.provider, ok: s.status == .ok, plan: s.plan, readAt: s.dataAsOf ?? s.fetchedAt,
                            windows: s.sortedWindows.map {
                                Limits.Window(id: $0.id, kind: $0.kind, scope: $0.scope, usedFraction: $0.usedFraction,
                                              resetsAt: $0.resetsAt, duration: $0.duration, isStale: $0.isStale ?? false)
                            })
        }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(Limits(updatedAt: state.updatedAt, providers: providers)) else { return }
        try? FileManager.default.createDirectory(at: limitsURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: limitsURL, options: .atomic)
    }
    #endif

    // Keys for group defaults shared with widgets.
    public enum Key {
        public static let showPaceMarker = "showPaceMarker"
        public static let colorByProvider = "colorByProvider"
        public static let historyMetric = "historyMetric"
        public static let heatmapPalette = "heatmapPalette"
        public static let zeroWhenBlocked = "zeroWhenBlocked"
    }
}
