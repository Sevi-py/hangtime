import Foundation

/// JSON shapes sent to the GNOME Shell extension. Dates are unix seconds; missing values are `null`.
/// The extension computes everything time-dependent itself (countdowns, even pace), so the panel stays
/// current between refreshes.
enum Wire {
    static func status(_ s: ProviderStatus) -> (String, String?) {
        switch s {
        case .ok: ("ok", nil)
        case .loggedOut: ("loggedOut", nil)
        case .notInstalled: ("notInstalled", nil)
        case .error(let m): ("error", m)
        }
    }

    static func window(_ w: UsageWindow) -> [String: Any] {
        [
            "id": w.id,
            "kind": w.kind.rawValue,
            "title": w.title,
            "scope": w.scope.json,
            "used": w.usedFraction,
            "resetsAt": (w.resetsAt?.unix).json,
            "duration": w.duration.json,
            "stale": w.isStale == true,
            "note": w.note.json,
            "asOf": (w.asOf?.unix).json,
        ]
    }

    static func reset(_ r: BankedReset) -> [String: Any] {
        [
            "id": r.id,
            "title": r.title,
            "detail": r.detail.json,
            "grantedAt": (r.grantedAt?.unix).json,
            "expiresAt": (r.expiresAt?.unix).json,
            "redeemable": r.redeemable,
        ]
    }

    static func snapshot(_ s: ProviderSnapshot) -> [String: Any] {
        let (status, message) = status(s.status)
        return [
            "provider": s.provider.rawValue,
            "status": status,
            "statusMessage": message.json,
            "plan": s.plan.json,
            "planName": Fmt.planName(s.plan).json,
            "account": s.account.json,
            "windows": s.sortedWindows.map(window),
            "bankedResets": s.bankedResets.map(reset),
            "availableResetCount": s.availableResetCount,
            "notes": s.notes,
            "fetchedAt": s.fetchedAt.unix,
            "cliVersion": s.cliVersion.json,
            "dataAsOf": (s.dataAsOf?.unix).json,
            "staleReason": s.staleReason.json,
        ]
    }

    /// Daily cost and tokens per provider (`days["2026-11-30"]["claude"] = [cost, tokens]`), plus the
    /// busiest models of the last 30 days.
    static func history(_ h: UsageHistory) -> [String: Any] {
        var days: [String: [String: [Double]]] = [:]
        var models: [String: (ProviderID, String, Double, Double)] = [:]
        let monthKey = DayFormatter.string(from: Calendar.current.date(byAdding: .day, value: -29,
                                                                      to: Calendar.current.startOfDay(for: .now)) ?? .now)
        for d in h.days {
            var entry = days[d.day, default: [:]][d.provider.rawValue] ?? [0, 0]
            entry[0] += d.costUSD ?? 0
            entry[1] += Double(d.totalTokens)
            days[d.day, default: [:]][d.provider.rawValue] = entry
            if d.day >= monthKey, let m = d.model {
                let key = "\(d.provider.rawValue)|\(m)"
                var v = models[key] ?? (d.provider, m, 0, 0)
                v.2 += d.costUSD ?? 0
                v.3 += Double(d.totalTokens)
                models[key] = v
            }
        }
        let top = models.values.sorted { ($0.2, $0.3) > ($1.2, $1.3) }.prefix(8).map {
            ["provider": $0.0.rawValue, "model": $0.1, "cost": $0.2, "tokens": $0.3] as [String: Any]
        }
        return [
            "source": h.source.rawValue,
            "updatedAt": h.updatedAt.unix,
            "hasCost": h.hasCost,
            "days": days,
            "models": Array(top),
        ]
    }

    static func t3(installed: Bool, cli: Bool, access: T3AccessState) -> [String: Any] {
        var out: [String: Any] = ["installed": installed, "cli": cli]
        switch access {
        case .unknown: out["state"] = "unknown"
        case .notInstalled: out["state"] = "notInstalled"
        case .none: out["state"] = "none"
        case .revoked: out["state"] = "revoked"
        case .invalid: out["state"] = "invalid"
        case .granted(let expires, let lastUsed):
            out["state"] = "granted"
            out["expires"] = (expires?.unix).json
            out["lastUsed"] = (lastUsed?.unix).json
        }
        return out
    }
}
