// Local-only harness. No supervisor, station, WebView, microphone or network.
import AppKit
import ActivityKit

@available(macOS 27.3, *)
@main struct Preview {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let window = NSWindow(contentRect: NSRect(x: 0,y: 0,width: 320,height: 80), styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "TX-5DR · FT8 Preview"
        window.center()
        let text = NSTextField(labelWithString: "FT8 DEMO · CQ → RX → −08 → RR73 → LOG")
        text.frame.origin = NSPoint(x: 18,y: 32)
        window.contentView?.addSubview(text)
        window.makeKeyAndOrderFront(nil)
        Task { @MainActor in
            app.activate()
            try? await Task.sleep(for: .seconds(1))
            let manager = ActivityManager.shared
            let demo = CommandLine.arguments.contains("--demo")
            let start = await manager.handle("preview")
            print("preview", start)
            guard start == 4 else { exit(1) }
            try? await Task.sleep(for: .seconds(demo ? 16 : 4))
            if !demo {
                let payload = #"{"phase":"wait","tx":false,"call":"TEST","message":"SIM","frequency":"TEST","label":"RX","deadline":0}"#
                let takeover = await manager.handle(payload)
                print("takeover", takeover)
                guard takeover == 3 else { exit(2) }
                try? await Task.sleep(for: .seconds(4))
                guard Activity<FT8>.activities.contains(where: { $0.content.state.call == "TEST" }) else { exit(3) }
                _ = await manager.handle("stop")
            }
            let end = await manager.handle("probe")
            print("finished", end)
            exit(end == 1 ? 0 : 4)
        }
        app.run()
    }
}
