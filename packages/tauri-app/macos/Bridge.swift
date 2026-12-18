import ActivityKit
import CoreGraphics
import Foundation

// PROLED XDR models only. A notch or permission to use menu-bar activities is insufficient.
enum IslandHardware {
    static let models: Set<String> = ["Mac17,10", "Mac17,11", "Mac17,12", "Mac17,13"]
    static func eligible(model: String, builtInActive: Bool) -> Bool {
        builtInActive && models.contains(model)
    }
    static let model: String = {
        var bytes = [CChar](repeating: 0, count: 128)
        var size = bytes.count
        guard sysctlbyname("hw.model", &bytes, &size, nil, 0) == 0 else { return "" }
        return String(cString: bytes)
    }()
    static var supported: Bool { models.contains(model) }
    static var available: Bool {
        guard supported else { return false }
        var ids = [CGDirectDisplayID](repeating: 0, count: 32)
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(32, &ids, &count) == .success else { return false }
        return eligible(model: model, builtInActive: ids.prefix(Int(count)).contains { CGDisplayIsBuiltin($0) != 0 })
    }
}

@available(macOS 27.3, *)
actor ActivityManager {
    static let shared = ActivityManager()
    private var initialized = false
    private var current: Activity<FT8>?
    private var suppressed = false
    private var generation = 0
    private var monitor: Task<Void, Never>?
    private var preview: Task<Void, Never>?

    private func finish() async {
        generation += 1
        preview?.cancel()
        preview = nil
        monitor?.cancel()
        monitor = nil
        let old = current
        current = nil
        if let old { await old.end(nil, dismissalPolicy: .immediate) }
    }

    private func observe(_ activity: Activity<FT8>, session: Int) {
        monitor = Task {
            for await state in activity.activityStateUpdates {
                guard !Task.isCancelled, session == generation else { return }
                if state == .dismissed || state == .ended {
                    suppressed = state == .dismissed && preview == nil
                    current = nil
                    preview?.cancel()
                    preview = nil
                    return
                }
            }
        }
    }

    private func write(_ state: FT8.ContentState) async throws {
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(35))
        if let activity = current {
            if activity.activityState == .dismissed { suppressed = true; return }
            if activity.activityState != .ended { await activity.update(content); return }
        }
        let activity = try Activity.request(attributes: FT8(), content: content, pushType: nil)
        current = activity
        observe(activity, session: generation)
    }

    private func play(_ frames: [FT8.ContentState], session: Int) async {
        for frame in frames {
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            guard session == generation, !Task.isCancelled, current != nil else { return }
            guard IslandHardware.available, ActivityAuthorizationInfo().areActivitiesEnabled else { await finish(); return }
            do { try await write(frame) } catch { await finish(); return }
        }
        // Keep the final LOG frame visible until the shared countdown reaches zero.
        if let end = frames.last?.deadline {
            let remaining = end / 1000 - Date().timeIntervalSince1970
            if remaining > 0 { try? await Task.sleep(for: .seconds(remaining)) }
        }
        if session == generation { await finish() }
    }

    // 0 unavailable, 1 ready, 2 denied, 3 active, 4 preview, 5 dismissed, -1 failed.
    func handle(_ input: String) async -> Int32 {
        if !initialized {
            initialized = true
            for orphan in Activity<FT8>.activities { await orphan.end(nil, dismissalPolicy: .immediate) }
        }
        if input == "stop" {
            suppressed = false
            let previous = Activity<FT8>.activities.filter { $0.id != current?.id }
            await finish()
            for activity in previous { await activity.end(nil, dismissalPolicy: .immediate) }
            return 1
        }
        guard IslandHardware.available else { if current != nil { await finish() }; return 0 }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { if current != nil { await finish() }; return 2 }
        if input == "probe" {
            if preview != nil { return 4 }
            if suppressed { return 5 }
            return current == nil ? 1 : 3
        }
        do {
            if input == "preview" {
                guard current == nil && !suppressed else { return suppressed ? 5 : 3 }
                let frames = FT8.demoFrames()
                try await write(frames[0])
                let session = generation
                preview = Task { await play(Array(frames.dropFirst()), session: session) }
                return 4
            }
            if suppressed { return 5 }
            let state = try JSONDecoder().decode(FT8.ContentState.self, from: Data(input.utf8))
            if preview != nil { await finish() }
            guard !Task.isCancelled else { return -1 }
            try await write(state)
            return suppressed ? 5 : 3
        } catch { NSLog("FT8 Live Activity: %@", String(describing: error)); return -1 }
    }
}

// The callback owns one Rust sender. Swift copies the payload before this call returns.
@_cdecl("tx5dr_live_activity_async")
public func liveActivity(_ json: UnsafePointer<CChar>, _ token: UInt,
                         _ completion: @escaping @convention(c) (UInt, Int32) -> Void) {
    guard #available(macOS 27.3, *), IslandHardware.supported else { completion(token, 0); return }
    let input = String(cString: json)
    Task { completion(token, await ActivityManager.shared.handle(input)) }
}
