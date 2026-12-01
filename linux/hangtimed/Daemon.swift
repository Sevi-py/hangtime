import Foundation

/// Settings sent by the extension (stored in GSettings there). Parsed leniently, like the providers' payloads.
struct DaemonSettings {
    var commands: [ProviderID: String] = [:]
    var enabled: [ProviderID: Bool] = [:]
    var order: [ProviderID] = ProviderID.allCases
    var refreshMinutes: Double = 0
    var showModelLimits = true
    var claudeProbe = true
    var historySource: HistorySourcePreference = .automatic
    var notify = LinuxNotifier.Prefs()
    var timeFormat = "system"
    var dateFormat = "system"

    init() {}

    init(json o: [String: Any]) {
        for p in ProviderID.allCases {
            if let c = (o["commands"] as? [String: Any])?[p.rawValue] as? String { commands[p] = c }
            if let e = (o["enabled"] as? [String: Any])?[p.rawValue] as? Bool { enabled[p] = e }
        }
        let stored = ((o["order"] as? [String]) ?? []).compactMap(ProviderID.init(rawValue:))
        order = stored + ProviderID.allCases.filter { !stored.contains($0) }
        refreshMinutes = JSON.double(o["refreshMinutes"]) ?? 0
        showModelLimits = o["showModelLimits"] as? Bool ?? true
        claudeProbe = o["claudeProbe"] as? Bool ?? true
        historySource = (o["historySource"] as? String).flatMap(HistorySourcePreference.init(rawValue:)) ?? .automatic
        notify.notifyWhenAnyLimitResets = o["notifyWhenAnyLimitResets"] as? Bool ?? false
        notify.lowThresholdAlerts = o["lowThresholdAlerts"] as? Bool ?? false
        notify.lowThreshold = JSON.double(o["lowThreshold"]) ?? 0.1
        notify.notifyResetExpiry = o["notifyResetExpiry"] as? Bool ?? false
        notify.notifyLoggedOut = o["notifyLoggedOut"] as? Bool ?? false
        timeFormat = o["timeFormat"] as? String ?? "system"
        dateFormat = o["dateFormat"] as? String ?? "system"
    }

    func command(for p: ProviderID) -> String {
        let c = commands[p]?.trimmingCharacters(in: .whitespaces) ?? ""
        return c.isEmpty ? p.defaultCommand : c
    }

    /// Makes the values the shared code reads from UserDefaults match these settings.
    func apply() {
        UserDefaults.standard.set(showModelLimits, forKey: "showModelLimits")
        UserDefaults.standard.set(claudeProbe, forKey: ClaudeProvider.probeSettingKey)
        SharedStore.defaults.set(timeFormat, forKey: DateFmt.Key.time)
        SharedStore.defaults.set(dateFormat, forKey: DateFmt.Key.date)
    }
}

/// What the macOS `AppModel` does, without the UI: finds the CLIs, refreshes on a timer, loads history,
/// runs actions (sign in, redeem, reset alerts) and publishes the state to the extension after every change.
actor Daemon {
    let demo: Bool
    private var settings = DaemonSettings()
    private var started = false

    private var snapshots: [ProviderID: ProviderSnapshot] = [:]
    private var install: [ProviderID: CLIState] = [:]
    private var history = UsageHistory() { didSet { historyWire = Wire.history(history) } }
    private var historyWire = Wire.history(UsageHistory())
    private var t3Installed = false
    private var t3CLI = false
    private var t3Access = T3AccessState.unknown
    private var isRefreshing = false
    private var isLoadingHistory = false
    private var lastRefresh: Date?
    private var busy: Set<String> = []

    private var lastDetect: Date?
    private var lastHistoryLoad: Date?
    private var previous: [ProviderID: ProviderSnapshot] = [:]
    private var loop: Task<Void, Never>?
    private let notifier = LinuxNotifier()

    init(demo: Bool) {
        self.demo = demo
    }

    /// Shows the last known numbers right away (the panel isn't empty while the first refresh runs).
    func boot() {
        if !demo, let cached = SharedStore.load() {
            for s in cached.providers { snapshots[s.provider] = s }
            history = cached.history
            historyWire = Wire.history(history)
            for p in cached.visibleProviders { install[p] = .installed(version: cached.snapshot(for: p)?.cliVersion) }
        }
        publish()
    }

    var visibleProviders: [ProviderID] {
        settings.order.filter { (settings.enabled[$0] ?? true) && (install[$0]?.isInstalled ?? false) }
    }

    // MARK: Commands

    func handle(_ line: String) {
        guard let msg = JSON.object(line), let cmd = msg["cmd"] as? String else {
            Output.log("ignoring malformed command")
            return
        }
        let provider = (msg["provider"] as? String).flatMap(ProviderID.init(rawValue:))
        switch cmd {
        case "settings":
            applySettings(DaemonSettings(json: msg))
        case "refresh":
            let withHistory = msg["history"] as? Bool ?? false
            let force = msg["force"] as? Bool ?? false
            Task { await self.refreshAll(includeHistory: withHistory, forceDetect: force) }
        case "reloadHistory":
            Task { await self.reloadHistory() }
        case "login":
            if let provider { Task { await self.login(provider) } }
        case "redeem":
            if let provider { Task { await self.redeem(provider, resetID: msg["reset"] as? String) } }
        case "toggleAlert":
            if let provider, let wid = msg["window"] as? String,
               let w = snapshots[provider]?.window(id: wid) {
                notifier.toggleResetAlert(provider: provider, window: w)
                DefaultsStore.save()
                publish()
            }
        case "t3":
            let action = msg["action"] as? String ?? "status"
            Task { await self.t3(action) }
        default:
            Output.log("unknown command \(cmd)")
        }
    }

    private func applySettings(_ new: DaemonSettings) {
        let old = settings
        settings = new
        new.apply()
        guard started else {
            started = true
            Task { await self.refreshAll(includeHistory: true, forceDetect: true) }
            scheduleLoop()
            Task { await self.refreshT3Access() }
            return
        }
        if old.refreshMinutes != new.refreshMinutes { scheduleLoop() }
        let providersChanged = old.commands != new.commands || old.enabled != new.enabled || old.order != new.order
        if providersChanged {
            Task { await self.refreshAll(includeHistory: true, forceDetect: old.commands != new.commands) }
        } else if old.historySource != new.historySource {
            Task { await self.reloadHistory() }
        } else if old.showModelLimits != new.showModelLimits || old.claudeProbe != new.claudeProbe {
            publish()
        }
    }

    // MARK: Timer

    /// Wakes every 20 s; refreshes when the interval is up or after a suspend (the clock jumped).
    private func scheduleLoop() {
        loop?.cancel()
        loop = Task {
            var lastTick = Date.now
            var next = Date.now.addingTimeInterval(self.interval)
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                if Task.isCancelled { break }
                let now = Date.now
                let resumed = now.timeIntervalSince(lastTick) > 90
                lastTick = now
                if resumed || now >= next {
                    await self.refreshAll(includeHistory: false, forceDetect: false)
                    next = Date.now.addingTimeInterval(self.interval)
                }
            }
        }
    }

    /// "As often as possible" (0) = every minute; providers protect themselves (Claude's minimum interval).
    private var interval: TimeInterval { max(1, settings.refreshMinutes) * 60 }

    // MARK: Refresh

    private func detectCLIs(force: Bool) async {
        if demo {
            for p in ProviderID.allCases { install[p] = .installed(version: Demo.version(p)) }
            return
        }
        if !force, let lastDetect, Date.now.timeIntervalSince(lastDetect) < 600,
           ProviderID.allCases.allSatisfy({ install[$0] != nil && install[$0] != .unknown }) { return }
        lastDetect = .now
        if force { await Shell.shared.invalidate() }
        let commands = Dictionary(uniqueKeysWithValues: ProviderID.allCases.map { ($0, settings.command(for: $0)) })
        let found = await withTaskGroup(of: (ProviderID, CLIState).self) { group in
            for p in ProviderID.allCases {
                let cmd = commands[p]!
                group.addTask {
                    guard await Shell.shared.resolve(cmd) != nil else { return (p, .missing) }
                    let v = await Providers.all[p]?.cliVersion(command: cmd)
                    return (p, .installed(version: v))
                }
            }
            var out: [(ProviderID, CLIState)] = []
            for await r in group { out.append(r) }
            return out
        }
        for (p, state) in found { install[p] = state }
        t3Installed = T3CodeHistory.isInstalled
        t3CLI = await Shell.shared.resolve("t3") != nil
    }

    func refreshAll(includeHistory: Bool, forceDetect: Bool) async {
        guard !isRefreshing else { return }
        isRefreshing = true
        publish()

        await detectCLIs(force: forceDetect)
        let targets = visibleProviders
        if demo {
            for p in targets { snapshots[p] = Demo.snapshot(p) }
        } else {
            let commands = Dictionary(uniqueKeysWithValues: targets.map { ($0, settings.command(for: $0)) })
            await withTaskGroup(of: ProviderSnapshot?.self) { group in
                for p in targets {
                    let cmd = commands[p]!
                    group.addTask { await Providers.all[p]?.fetch(command: cmd) }
                }
                for await snap in group {
                    guard let snap else { continue }
                    store(snap)
                    publish()   // each provider shows up as soon as it's done
                }
            }
        }
        lastRefresh = .now
        isRefreshing = false
        notifier.evaluate(old: previous, new: snapshots, providers: targets, prefs: settings.notify)
        previous = snapshots
        persist()
        publish()

        let stale = lastHistoryLoad.map { Date.now.timeIntervalSince($0) > 15 * 60 } ?? true
        if (includeHistory || stale) && !isLoadingHistory {
            await reloadHistory()
        }
    }

    private func store(_ fresh: ProviderSnapshot) {
        var snap = fresh
        if case .installed(let v) = install[snap.provider] { snap.cliVersion = v }
        // Keep the last good numbers visible on transient errors.
        if case .error = snap.status, let old = snapshots[snap.provider], snap.windows.isEmpty {
            snap.windows = old.windows
            snap.bankedResets = old.bankedResets
            snap.plan = snap.plan ?? old.plan
        }
        snapshots[snap.provider] = snap
    }

    private func refresh(_ p: ProviderID) async {
        if demo { snapshots[p] = Demo.snapshot(p); publish(); return }
        guard let provider = Providers.all[p] else { return }
        store(await provider.fetch(command: settings.command(for: p)))
        persist()
        publish()
    }

    func reloadHistory() async {
        guard !isLoadingHistory else { return }
        isLoadingHistory = true
        publish()
        if demo {
            history = Demo.history()
        } else {
            let pref = settings.historySource
            let providers = visibleProviders
            var commands: [ProviderID: String] = [:]
            for p in ProviderID.allCases { commands[p] = settings.command(for: p) }
            history = await Task.detached(priority: .utility) {
                await HistoryLoader.load(preference: pref, providers: providers, commands: commands)
            }.value
        }
        lastHistoryLoad = .now
        isLoadingHistory = false
        persist()
        publish()
    }

    // MARK: Actions

    private func toast(_ text: String) {
        Output.send(["type": "toast", "text": text])
    }

    private func login(_ p: ProviderID) async {
        let key = "login.\(p.rawValue)"
        guard !busy.contains(key) else { return }
        busy.insert(key)
        publish()
        do {
            if !demo { try await Providers.all[p]?.login(command: settings.command(for: p)) }
            toast("\(p.shortName): signed in")
        } catch {
            toast("\(p.shortName) sign-in failed: \(error.localizedDescription)")
        }
        busy.remove(key)
        await refresh(p)
    }

    private func redeem(_ p: ProviderID, resetID: String?) async {
        let reset = resetID.flatMap { id in snapshots[p]?.bankedResets.first { $0.id == id } }
        let key = "redeem.\(p.rawValue).\(reset?.id ?? "any")"
        guard !busy.contains(key) else { return }
        busy.insert(key)
        publish()
        do {
            if demo {
                try await Task.sleep(nanoseconds: 1_000_000_000)
                toast("Demo mode: nothing was redeemed.")
            } else if let message = try await Providers.all[p]?.redeem(reset: reset, command: settings.command(for: p)) {
                toast(message)
            }
        } catch {
            toast("Couldn't redeem: \(error.localizedDescription)")
        }
        busy.remove(key)
        await refresh(p)
    }

    // MARK: T3 Code

    private func refreshT3Access() async {
        guard !demo else { return }
        t3Installed = T3CodeHistory.isInstalled
        t3CLI = await Shell.shared.resolve("t3") != nil
        t3Access = await T3CodeHistory.accessState()
        publish()
    }

    private func t3(_ action: String) async {
        guard !demo else { return }
        switch action {
        case "grant":
            busy.insert("t3")
            publish()
            do {
                UserDefaults.standard.set(false, forKey: "t3AccessRevoked")
                _ = try await T3CodeHistory.issueToken()
                toast("T3 Code access granted")
            } catch {
                toast(error.localizedDescription)
            }
            busy.remove("t3")
            await refreshT3Access()
            await reloadHistory()
        case "revoke":
            busy.insert("t3")
            publish()
            await T3CodeHistory.revoke()
            UserDefaults.standard.set(true, forKey: "t3AccessRevoked")
            busy.remove("t3")
            await refreshT3Access()
            await reloadHistory()
        default:
            await refreshT3Access()
        }
        DefaultsStore.save()
    }

    // MARK: Publishing

    private func publish() {
        let visible = visibleProviders
        let providers: [[String: Any]] = settings.order.map { p in
            var o: [String: Any] = [
                "id": p.rawValue, "name": p.displayName, "shortName": p.shortName,
                "enabled": settings.enabled[p] ?? true,
                "command": settings.command(for: p),
            ]
            switch install[p] {
            case .installed(let v)?: o["installed"] = true; o["version"] = v.json
            case .missing?: o["installed"] = false
            default: o["installed"] = NSNull()
            }
            if let s = snapshots[p] { o["snapshot"] = Wire.snapshot(s) }
            return o
        }
        Output.send([
            "type": "state",
            "demo": demo,
            "refreshing": isRefreshing,
            "loadingHistory": isLoadingHistory,
            "lastRefresh": (lastRefresh?.unix).json,
            "busy": Array(busy).sorted(),
            "providers": providers,
            "visible": visible.map(\.rawValue),
            "armed": Array(notifier.armed.keys).sorted(),
            "history": historyWire,
            "t3": Wire.t3(installed: t3Installed, cli: t3CLI, access: t3Access),
        ])
    }

    /// Saves Claude's backoff state etc. and the last snapshot (`~/.local/share/hangtime/state.json`, also handy
    /// for scripts and other panels).
    private func persist() {
        DefaultsStore.save()
        #if os(Linux)
        if !demo {
            SharedStore.save(SharedState(providers: Array(snapshots.values), history: history,
                                         updatedAt: .now, visibleProviders: visibleProviders))
        }
        #endif
    }
}
