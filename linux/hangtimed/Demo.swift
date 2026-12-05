import Foundation

/// `hangtimed --demo`: made-up numbers for every provider, so the extension can be tried and screenshotted
/// without any CLI installed or signed in. Nothing is fetched and nothing is redeemed.
enum Demo {
    static func version(_ p: ProviderID) -> String {
        switch p {
        case .claude: "2.1.330"
        case .codex: "0.130.0"
        case .grok: "1.0.92"
        case .antigravity: "1.5.14"
        }
    }

    /// Reset times count down from when the demo started, so they stay put across refreshes (and alerts
    /// don't fire again for every "new" reset time).
    static let start = Date.now

    static func snapshot(_ p: ProviderID, now: Date = start) -> ProviderSnapshot {
        var s = ProviderSnapshot(provider: p, status: .ok, cliVersion: version(p))
        s.dataAsOf = .now
        func w(_ id: String, _ kind: WindowKind, _ title: String, scope: String? = nil,
               used: Double, resetsIn: TimeInterval, duration: TimeInterval) -> UsageWindow {
            UsageWindow(id: id, kind: kind, title: title, scope: scope, usedFraction: used,
                        resetsAt: now.addingTimeInterval(resetsIn), duration: duration)
        }
        switch p {
        case .claude:
            s.plan = "max_5x"
            s.account = "demo@example.com"
            s.windows = [
                w("limits.session.all", .session, "Session (5h)", used: 0.23, resetsIn: 2.5 * 3600, duration: 5 * 3600),
                w("limits.weekly_all.all", .weekly, "Weekly", used: 0.98, resetsIn: 21 * 3600, duration: 7 * 86400),
                w("limits.weekly_scoped.Fable", .model, "Weekly · Fable", scope: "Fable", used: 1, resetsIn: 21 * 3600,
                  duration: 7 * 86400),
            ]
            s.windows[2].note = "Up to 50% of weekly · 50% of weekly used"
        case .codex:
            s.plan = "plus"
            s.windows = [
                w("codex.primary", .session, "Session (5h)", used: 0.70, resetsIn: 2.6 * 3600, duration: 5 * 3600),
                w("codex.secondary", .weekly, "Weekly", used: 1, resetsIn: 3 * 86400 + 4 * 3600, duration: 7 * 86400),
            ]
            s.bankedResets = [BankedReset(id: "demo-credit", title: "Rate limit reset", grantedAt: now.addingTimeInterval(-86400 * 3),
                                          expiresAt: now.addingTimeInterval(11 * 86400), redeemable: true)]
            s.bankedResetCount = 1
        case .grok:
            s.plan = "supergrok"
            s.windows = [w("credits", .weekly, "Weekly", used: 0.0, resetsIn: 4 * 86400, duration: 7 * 86400)]
        case .antigravity:
            s.plan = "pro"
            s.windows = [
                w("agy.gemini-weekly", .weekly, "Weekly · Gemini", scope: "Gemini", used: 0.4,
                  resetsIn: 3 * 86400, duration: 7 * 86400),
                w("agy.3p-weekly", .model, "Weekly · Claude & GPT", scope: "Claude & GPT", used: 0.2,
                  resetsIn: 5 * 86400, duration: 7 * 86400),
                w("agy.3p-5h", .model, "Session (5h) · Claude & GPT", scope: "Claude & GPT", used: 0.1,
                  resetsIn: 4 * 3600, duration: 5 * 3600),
            ]
        }
        return s
    }

    static func history(now: Date = .now) -> UsageHistory {
        let cal = Calendar.current
        var days: [DailyUsage] = []
        var seed: UInt64 = 42
        func rnd() -> Double {
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            return Double(seed >> 33) / Double(1 << 31)
        }
        for offset in 0..<365 {
            guard let date = cal.date(byAdding: .day, value: -offset, to: cal.startOfDay(for: now)) else { continue }
            let weekend = cal.isDateInWeekend(date)
            let day = DayFormatter.string(from: date)
            for (p, model, scale) in [(ProviderID.claude, "claude-opus-5-5", 1.0), (.codex, "gpt-6.1-sol", 0.45),
                                      (.grok, "grok-5", 0.12)] {
                let r = rnd()
                if r < (weekend ? 0.55 : 0.12) { continue }
                let tokens = Int((20_000_000 + r * 80_000_000) * scale * (offset < 120 ? 1 : 0.4))
                days.append(DailyUsage(day: day, provider: p, model: model, inputTokens: tokens / 50,
                                       outputTokens: tokens / 40, cacheReadTokens: tokens * 8 / 10,
                                       cacheWriteTokens: tokens / 10, costUSD: Double(tokens) / 1_000_000 * 1.6))
            }
        }
        return UsageHistory(days: days, source: .cliLogs)
    }
}
