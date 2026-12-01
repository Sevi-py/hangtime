import Foundation

/// The macOS `Notifier`'s rules, for Linux. Notifications are posted by the GNOME Shell extension (so they carry
/// Hangtime's icon and open the panel when clicked); scheduled ones ("limit reset", "banked reset expires tomorrow")
/// are timers here, re-armed after every refresh like the macOS app re-adds its pending requests.
final class LinuxNotifier {
    struct Prefs {
        var notifyWhenAnyLimitResets = false
        var lowThresholdAlerts = false
        var lowThreshold = 0.1
        var notifyResetExpiry = false
        var notifyLoggedOut = false
    }

    private let d = UserDefaults.standard
    private var scheduled: [String: (at: Date, task: Task<Void, Never>)] = [:]

    /// "provider|windowId" → the reset time (unix seconds) the user wants to hear about (same key as macOS).
    private(set) var armed: [String: Double] {
        get { (d.dictionary(forKey: "armedResetAlertsV2") as? [String: Double]) ?? [:] }
        set { d.set(newValue, forKey: "armedResetAlertsV2") }
    }

    private var lowAlerted: Set<String> {
        get { Set(d.stringArray(forKey: "lowAlerted") ?? []) }
        set { d.set(Array(newValue), forKey: "lowAlerted") }
    }

    static func key(_ p: ProviderID, _ w: UsageWindow) -> String { "\(p.rawValue)|\(w.id)" }

    func isArmed(_ p: ProviderID, _ w: UsageWindow) -> Bool { armed[Self.key(p, w)] != nil }

    func toggleResetAlert(provider p: ProviderID, window w: UsageWindow) {
        let k = Self.key(p, w)
        if armed[k] != nil {
            armed.removeValue(forKey: k)
            cancel("reset.\(k)")
        } else {
            armed[k] = w.resetsAt?.timeIntervalSince1970 ?? Date.now.addingTimeInterval(7 * 86400).timeIntervalSince1970
            scheduleReset(p, w)
        }
    }

    // MARK: Delivery

    private func post(_ id: String, _ title: String, _ body: String) {
        Output.send(["type": "notify", "id": id, "title": title, "body": body])
    }

    private func schedule(_ id: String, at: Date, _ title: String, _ body: String) {
        if let existing = scheduled[id], abs(existing.at.timeIntervalSince(at)) < 1 { return }
        cancel(id)
        let delay = max(1, at.timeIntervalSinceNow)
        let task = Task {
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            Output.send(["type": "notify", "id": id, "title": title, "body": body])
        }
        scheduled[id] = (at, task)
    }

    private func cancel(_ id: String) {
        scheduled.removeValue(forKey: id)?.task.cancel()
    }

    private func scheduleReset(_ p: ProviderID, _ w: UsageWindow) {
        guard let at = w.resetsAt, at > .now else { return }
        schedule("reset.\(Self.key(p, w))", at: at.addingTimeInterval(5), "\(p.shortName) limit reset",
                 "Your \(w.title.lowercased()) limit is available again.")
    }

    // MARK: Rules (same as macOS)

    func evaluate(old: [ProviderID: ProviderSnapshot], new: [ProviderID: ProviderSnapshot],
                  providers: [ProviderID], prefs s: Prefs) {
        var armedNow = armed
        var low = lowAlerted

        for p in providers {
            guard let snap = new[p] else { continue }

            if s.notifyLoggedOut, snap.status == .loggedOut, old[p]?.status != .loggedOut, old[p] != nil {
                post("loggedout.\(p.rawValue)", "\(p.displayName) is signed out", "Open Hangtime to sign in again.")
            }

            for w in snap.windows {
                let k = Self.key(p, w)
                if s.notifyWhenAnyLimitResets, w.isExhausted, armedNow[k] == nil, let r = w.resetsAt {
                    armedNow[k] = r.timeIntervalSince1970
                }
                if let target = armedNow[k] {
                    if Date.now.timeIntervalSince1970 >= target + 30 {
                        armedNow.removeValue(forKey: k)
                    } else {
                        if let r = w.resetsAt, abs(r.timeIntervalSince1970 - target) > 60, r > .now {
                            armedNow[k] = r.timeIntervalSince1970
                        }
                        if !w.isExhausted && old[p]?.window(id: w.id)?.isExhausted == true {
                            // Freed up early (banked reset): tell the user now and disarm.
                            cancel("reset.\(k)")
                            post("reset.\(k).now", "\(p.shortName) limit available again",
                                 "Your \(w.title.lowercased()) limit was reset.")
                            armedNow.removeValue(forKey: k)
                        } else {
                            scheduleReset(p, w)
                        }
                    }
                }
                let lk = "\(k)|\(Int(w.resetsAt?.timeIntervalSince1970 ?? 0))"
                if s.lowThresholdAlerts, w.remainingFraction <= s.lowThreshold, !w.isExhausted, !low.contains(lk) {
                    low.insert(lk)
                    post("low.\(lk)", "\(p.shortName): \(Fmt.percent(w.remainingFraction)) left",
                         "\(w.title) – \(Fmt.resets(w.resetsAt).lowercasingFirst).")
                }
            }

            if !s.notifyResetExpiry {
                for id in scheduled.keys where id.hasPrefix("expiry.\(p.rawValue).") { cancel(id) }
            } else {
                for r in snap.bankedResets {
                    guard let exp = r.expiresAt, exp.timeIntervalSinceNow > 24 * 3600 else { continue }
                    schedule("expiry.\(p.rawValue).\(r.id)", at: exp.addingTimeInterval(-24 * 3600),
                             "\(p.shortName) banked reset expires tomorrow",
                             "\(r.title) expires \(DateFmt.dateTime(exp)). Use it before it's gone.")
                }
            }
        }
        // Timers for alerts that were disarmed (or whose window disappeared) go away too.
        for id in scheduled.keys where id.hasPrefix("reset.") && armedNow[String(id.dropFirst(6))] == nil {
            cancel(id)
        }
        armed = armedNow
        if low.count > 200 { low = Set(low.suffix(100)) }
        lowAlerted = low
    }
}
