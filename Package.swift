// swift-tools-version:5.10
// Linux backend (`hangtimed`) for the GNOME Shell extension in `linux/`. It compiles the macOS app's provider and
// history code unchanged (Linux differences are behind `#if os(Linux)`), so both platforms read limits the same way.
// The macOS app itself is built from `project.yml` / Hangtime.xcodeproj, not from this package.
import Foundation
import PackageDescription

/// The daemon compiles these files from the macOS app's tree.
let sources = [
    "Shared/Models.swift",
    "Shared/Theme.swift",
    "Shared/DateFormatting.swift",
    "Shared/SharedStore.swift",
    "App/Support/Shell.swift",
    "App/Providers/UsageProvider.swift",
    "App/Providers/JSONRPCProcess.swift",
    "App/Providers/ClaudeProvider.swift",
    "App/Providers/CodexProvider.swift",
    "App/Providers/GrokProvider.swift",
    "App/Providers/AntigravityProvider.swift",
    "App/History/LocalLogHistory.swift",
    "App/History/Pricing.swift",
    "App/History/T3CodeHistory.swift",
    "linux/hangtimed",
]

/// Everything else in the repository, so SwiftPM doesn't warn about unhandled files. Local build output (Xcode's
/// `build/`, release `dist/`) is only excluded when present, since excluding a missing path is a warning too.
let excluded = [
    "AGENTS.md", "LICENSE", "README.md", "project.yml", "Config", "Hangtime.xcodeproj", "Resources", "Widgets", "docs",
    "scripts", "App/Debug", "App/HangtimeApp.swift", "App/Model", "App/Views", "App/Support/SelfInstaller.swift",
    "App/Support/Updater.swift", "Shared/Brand.xcassets", "Shared/Components.swift", "Shared/DarwinNotify.swift",
    "linux/gnome-extension", "linux/install.sh", "linux/package.sh", "linux/packaging", "linux/README.md", "linux/tests",
] + ["build", "dist"].filter {
    FileManager.default.fileExists(atPath: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent($0).path)
}

let package = Package(
    name: "Hangtime",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "hangtimed", targets: ["hangtimed"]),
    ],
    dependencies: [
        // Codex compresses finished session logs (`.jsonl.zst`).
        .package(url: "https://github.com/facebook/zstd", exact: "1.5.7"),
    ],
    targets: [
        .executableTarget(
            name: "hangtimed",
            dependencies: [.product(name: "libzstd", package: "zstd")],
            path: ".",
            exclude: excluded,
            sources: sources
        ),
    ]
)
