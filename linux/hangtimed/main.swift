import Foundation

// hangtimed: Hangtime's Linux backend. The GNOME Shell extension starts it and talks to it over stdio:
//
//   extension → daemon (one JSON object per line): {"cmd": "settings", …}, {"cmd": "refresh", "history": true},
//                {"cmd": "login", "provider": "claude"}, {"cmd": "redeem", "provider": "codex", "reset": "<id>"},
//                {"cmd": "toggleAlert", "provider": "claude", "window": "<id>"}, {"cmd": "reloadHistory"},
//                {"cmd": "t3", "action": "grant" | "revoke" | "status"}
//   daemon → extension: {"type": "state", …} after every change, {"type": "toast", "text": …},
//                {"type": "notify", "id": …, "title": …, "body": …}
//
// It exits when stdin closes (the extension was disabled or GNOME Shell restarted).
//
// Other modes, for debugging:
//   hangtimed dump [--history] [--providers claude,codex]   one refresh, printed as JSON
//   hangtimed --demo                                        made-up data, nothing is fetched
//   hangtimed --version

/// The packaged version lives in the extension's metadata.json (`<extension>/bin/hangtimed` → `<extension>/metadata.json`),
/// which the build script stamps with MARKETING_VERSION from project.yml.
let hangtimeVersion: String = {
    // /proc/self/exe also works when started through PATH or the /usr/bin/hangtimed symlink of distro packages.
    let path = (try? FileManager.default.destinationOfSymbolicLink(atPath: "/proc/self/exe")) ?? CommandLine.arguments[0]
    let exe = URL(fileURLWithPath: path).resolvingSymlinksInPath()
    let meta = exe.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("metadata.json")
    guard let d = try? Data(contentsOf: meta), let o = JSON.object(d), let v = o["version-name"] as? String else { return "dev" }
    return v
}()

let args = Array(CommandLine.arguments.dropFirst())

func option(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

if args.contains("--version") || args.first == "version" {
    print("hangtimed \(hangtimeVersion)")
    exit(0)
}

if args.contains("--help") || args.contains("-h") {
    print("""
    hangtimed \(hangtimeVersion): Hangtime's backend for the GNOME Shell extension.

    Usage:
      hangtimed [--demo]                 stdio mode (started by the extension)
      hangtimed dump [--history] [--providers claude,codex,grok,antigravity]
      hangtimed --version
    """)
    exit(0)
}

#if os(Linux)
// Fully static builds (Swift's static Linux SDK) bundle curl without knowing where this distro keeps its CA
// certificates; point FoundationNetworking at the system bundle.
if ProcessInfo.processInfo.environment["URLSessionCertificateAuthorityInfoFile"] == nil {
    let bundles = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt",
                   "/etc/ssl/ca-bundle.pem", "/etc/ssl/cert.pem", "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem"]
    if let bundle = bundles.first(where: { FileManager.default.fileExists(atPath: $0) }) {
        setenv("URLSessionCertificateAuthorityInfoFile", bundle, 1)
    }
}
#endif

DefaultsStore.enabled = !args.contains("--demo")
DefaultsStore.load()

if args.first == "dump" {
    // One refresh, printed as JSON (like `Hangtime --dump` on macOS).
    let only = option("--providers")?.split(separator: ",").compactMap { ProviderID(rawValue: String($0)) }
    var out: [String: Any] = [:]
    var providers: [[String: Any]] = []
    for p in only ?? ProviderID.allCases {
        let cmd = p.defaultCommand
        guard await Shell.shared.resolve(cmd) != nil else {
            providers.append(["provider": p.rawValue, "installed": false])
            continue
        }
        var snap = Wire.snapshot(await Providers.all[p]!.fetch(command: cmd))
        snap["installed"] = true
        providers.append(snap)
    }
    out["providers"] = providers
    if args.contains("--history") {
        out["history"] = Wire.history(await HistoryLoader.load(preference: .cliLogs, providers: only ?? ProviderID.allCases,
                                                               commands: [:]))
    }
    DefaultsStore.save()
    let data = try JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
    FileHandle.standardOutput.write(data)
    print()
    exit(0)
}

let daemon = Daemon(demo: args.contains("--demo"))
await daemon.boot()

// stdin is read on its own thread; commands are handled in order (long actions run in their own tasks).
let (lines, continuation) = AsyncStream.makeStream(of: String.self)
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if !line.isEmpty { continuation.yield(line) }
    }
    continuation.finish()
}
for await line in lines {
    await daemon.handle(line)
}
DefaultsStore.save()
exit(0)
