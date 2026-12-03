import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// xAI Grok CLI ("Grok Build"). Reads the CLI's login from `~/.grok/auth.json` and asks the same
/// billing endpoint the CLI's `/usage` command uses. Grok plans currently expose a single
/// credit-based window (weekly on most plans); we map whatever period the backend reports.
struct GrokProvider: UsageProvider {
    let id = ProviderID.grok
    private static let api = URL(string: "https://cli-chat-proxy.grok.com/v1/")!

    static var home: URL {
        if let h = ProcessInfo.processInfo.environment["GROK_HOME"], !h.isEmpty {
            return URL(fileURLWithPath: (h as NSString).expandingTildeInPath)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".grok")
    }

    struct Auth { var token: String; var expiresAt: Date?; var email: String? }

    /// Entries of `auth.json`, keyed by issuer (e.g. "https://auth.x.ai::<client>", or "cursor::session" for a
    /// Cursor login in Grok 2.x).
    private static func authEntries() -> [String: [String: Any]] {
        guard let data = try? Data(contentsOf: home.appendingPathComponent("auth.json")),
              let obj = JSON.object(data) else { return [:] }
        return obj.compactMapValues { $0 as? [String: Any] }
    }

    static func hasLogin() -> Bool {
        authEntries().values.contains { (JSON.string($0["key"]) ?? JSON.string($0["access_token"]) ?? "").isEmpty == false }
    }

    /// The xAI login, for the billing API Grok 1.x uses. A Cursor session's token isn't accepted there.
    static func readAuth() -> Auth? {
        let entries = authEntries()
            .filter { key, e in
                !key.hasPrefix("cursor::") && !(JSON.string(e["oidc_issuer"]) ?? "").contains("cursor.com")
            }
            .values
            .compactMap { e -> Auth? in
                guard let key = JSON.string(e["key"]) ?? JSON.string(e["access_token"]), !key.isEmpty else { return nil }
                return Auth(token: key, expiresAt: JSON.date(e["expires_at"]), email: JSON.string(e["email"]))
            }
        return entries.max { ($0.expiresAt ?? .distantPast) < ($1.expiresAt ?? .distantPast) }
    }

    func fetch(command: String) async -> ProviderSnapshot {
        let version = await cliVersion(command: command)
        // Grok 2.x can sign in with xAI or with Cursor, and reports usage for either through `grok usage --json`.
        if let major = version?.split(separator: ".").first.flatMap({ Int($0) }), major >= 2 {
            return await fetchViaCLI(command: command, version: version)
        }
        var snap = ProviderSnapshot(provider: id, status: .ok, cliVersion: version)
        guard var auth = Self.readAuth() else {
            return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
        }
        if let exp = auth.expiresAt, exp < Date.now.addingTimeInterval(60) {
            // Let the CLI refresh its own token (refresh tokens may rotate).
            _ = try? await Shell.shared.runCLI(command, ["models"], timeout: 30)
            auth = Self.readAuth() ?? auth
            if let exp2 = auth.expiresAt, exp2 < .now {
                return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
            }
        }
        snap.account = auth.email

        do {
            let billing = try await get("billing?format=credits", auth: auth, version: version)
            let config = (billing["config"] as? [String: Any]) ?? billing
            let used = JSON.double(config["creditUsagePercent"]) ?? JSON.double(config["usagePercent"]) ?? 0
            let period = config["currentPeriod"] as? [String: Any]
            let start = JSON.date(period?["start"]) ?? JSON.date(config["billingPeriodStart"])
            let end = JSON.date(period?["end"]) ?? JSON.date(config["billingPeriodEnd"])
            let type = (JSON.string(period?["type"]) ?? "").uppercased()
            let duration: TimeInterval? = (start != nil && end != nil) ? end!.timeIntervalSince(start!) : nil
            let kind: WindowKind
            let title: String
            if type.contains("WEEK") || (duration.map { abs($0 - 7 * 86400) < 3600 } ?? false) {
                (kind, title) = (.weekly, "Weekly")
            } else if type.contains("HOUR") || (duration.map { $0 <= 86400 } ?? false) {
                (kind, title) = (.session, "Session (\(Fmt.duration(duration ?? 0, compact: true)))")
            } else if type.contains("MONTH") {
                (kind, title) = (.other, "Monthly")
            } else {
                (kind, title) = (.other, duration.map { "\(Fmt.duration($0, compact: true)) period" } ?? "Plan usage")
            }
            if start != nil || end != nil || config["creditUsagePercent"] != nil {
                snap.windows.append(UsageWindow(id: "credits", kind: kind, title: title, usedFraction: used / 100,
                                                resetsAt: end, duration: duration))
            }
            if let cap = JSON.double((config["onDemandCap"] as? [String: Any])?["val"]), cap > 0 {
                let od = JSON.double((config["onDemandUsed"] as? [String: Any])?["val"]) ?? 0
                snap.windows.append(UsageWindow(id: "ondemand", kind: .other, title: "On-demand credits",
                                                usedFraction: od / cap, resetsAt: end, duration: duration))
            }
            if let bal = JSON.double((config["prepaidBalance"] as? [String: Any])?["val"]), bal > 0 {
                snap.notes.append("Prepaid balance: \(bal.formatted(.currency(code: "USD")))")
            }
        } catch GrokError.unauthorized {
            return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
        } catch {
            snap.status = .error("Couldn't load Grok usage: \(error.localizedDescription)")
        }

        if let settings = try? await get("settings", auth: auth, version: version) {
            snap.plan = JSON.string(settings["subscription_tier_display"]) ?? JSON.string(settings["subscription_tier"])
        }
        return snap
    }

    /// Grok 2.x: `grok whoami --format json` for the account, `grok usage --json` for the plan's limit. The CLI
    /// refreshes its own tokens on the way.
    private func fetchViaCLI(command: String, version: String?) async -> ProviderSnapshot {
        async let whoamiRun = try? Shell.shared.runCLI(command, ["whoami", "--format", "json"], timeout: 30)
        async let usageRun = try? Shell.shared.runCLI(command, ["usage", "--json"], timeout: 45)
        let (whoami, usage) = await (whoamiRun, usageRun)

        let me = whoami.flatMap { JSON.object($0.stdout) }
        if let me, (me["isAuthenticated"] as? Bool) == false {
            return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
        }
        if me == nil, !Self.hasLogin() {
            return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
        }
        var snap = ProviderSnapshot(provider: id, status: .ok, cliVersion: version)
        snap.account = JSON.string((me?["userInfo"] as? [String: Any])?["email"])

        guard let usage, usage.ok, let obj = JSON.object(usage.stdout) else {
            let out = ((usage?.stderr ?? "") + (usage?.stdout ?? "")).lowercased()
            if out.contains("not logged in") || out.contains("sign in") || out.contains("unauthenticated") {
                return ProviderSnapshot(provider: id, status: .loggedOut, cliVersion: version)
            }
            let tail = ((usage?.stderr ?? "") + (usage?.stdout ?? "")).split(separator: "\n").last.map(String.init)
            snap.status = .error("Couldn't load Grok usage" + (tail.map { ": \($0)" } ?? "."))
            return snap
        }
        snap.plan = JSON.string(obj["plan"])

        switch JSON.string(obj["status"]) ?? "ok" {
        case "ok":
            let period = JSON.string(obj["period"])?.lowercased()
            let (kind, title, duration): (WindowKind, String, TimeInterval?) = switch period {
            case "weekly": (.weekly, "Weekly", 7 * 86400)
            case "monthly": (.other, "Monthly", nil)
            default: (.other, "Plan usage", nil)
            }
            if let used = JSON.double(obj["usedPercent"]) {
                snap.windows.append(UsageWindow(id: "credits", kind: kind, title: title, usedFraction: used / 100,
                                                resetsAt: JSON.date(obj["resetsAt"]), duration: duration))
            }
            if let payg = obj["payAsYouGo"] as? [String: Any] {
                switch JSON.string(payg["mode"]) {
                case "limited":
                    if let cap = JSON.double(payg["limitCents"]), cap > 0 {
                        let used = JSON.double(payg["usedCents"]) ?? 0
                        snap.windows.append(UsageWindow(id: "ondemand", kind: .other, title: "On-demand usage",
                                                        usedFraction: used / cap, resetsAt: JSON.date(obj["resetsAt"]),
                                                        duration: duration))
                    }
                case "unlimited": snap.notes.append("On-demand usage: no limit")
                default: break
                }
            }
        case "managedByTeam": snap.notes.append("Usage limits are managed by your team.")
        case "apiKey": snap.notes.append("Signed in with an API key: billed per token, no plan limit.")
        case "modelEndpoint", "selfMetered": snap.notes.append("Uses your own model endpoint: no plan limit.")
        case "noBillingData": snap.notes.append("No billing data available.")
        default: break
        }
        return snap
    }

    enum GrokError: LocalizedError {
        case unauthorized, http(Int)
        var errorDescription: String? {
            switch self {
            case .unauthorized: "Not signed in"
            case .http(let c): "HTTP \(c)"
            }
        }
    }

    private func get(_ path: String, auth: Auth, version: String?) async throws -> [String: Any] {
        var req = URLRequest(url: URL(string: path, relativeTo: Self.api)!, timeoutInterval: 20)
        req.setValue("Bearer \(auth.token)", forHTTPHeaderField: "Authorization")
        req.setValue("xai-grok-cli", forHTTPHeaderField: "X-XAI-Token-Auth")
        if let version { req.setValue(version, forHTTPHeaderField: "x-grok-client-version") }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, resp) = try await URLSession.shared.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 || code == 403 { throw GrokError.unauthorized }
        guard (200..<300).contains(code) else { throw GrokError.http(code) }
        return JSON.object(data) ?? [:]
    }

    func redeem(reset: BankedReset?, command: String) async throws -> String {
        throw ShellError.failed("Grok doesn't offer banked resets.")
    }

    func login(command: String) async throws {
        // `grok login` opens the browser and listens on 127.0.0.1 for the callback.
        let r = try await Shell.shared.runCLI(command, ["login"], timeout: 600, keepStdinOpen: true)
        if r.ok, Self.hasLogin() { return }
        if r.timedOut { throw ShellError.failed("Sign-in timed out.") }
        let tail = (r.stdout + r.stderr).split(separator: "\n").suffix(2).joined(separator: " ")
        throw ShellError.failed(tail.isEmpty ? "Sign-in didn't complete." : tail)
    }

    func cliVersion(command: String) async -> String? {
        guard let r = try? await Shell.shared.runCLI(command, ["--version"], timeout: 10), r.ok else { return nil }
        // "grok 1.0.92 (b06756fd6256) [stable]"
        let parts = r.stdout.split(separator: " ")
        return parts.count > 1 ? String(parts[1]) : r.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
