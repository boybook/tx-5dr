import ActivityKit
import Foundation

// Decode the wire contract on CI even when its runtime predates macOS ActivityKit.
struct FT8 {
    // One accelerated exchange, with a single 15-second timer across all five frames.
    static func demoFrames(start: Date = .now) -> [ContentState] {
        let deadline = start.addingTimeInterval(15).timeIntervalSince1970 * 1000
        let steps: [(ContentState.Phase, String, String)] = [
            (.cq, "CQ", "CQ DEMO-A OM89"),
            (.reply, "RX", "DEMO-A DEMO-B PM95"),
            (.report, "−08", "DEMO-B DEMO-A -08"),
            (.closing, "RR73", "DEMO-B DEMO-A RR73"),
            (.logged, "LOG", "DEMO-A DEMO-B 73"),
        ]
        return steps.map { phase, label, message in
            ContentState(phase: phase, tx: [.cq, .report, .closing].contains(phase),
                         call: "DEMO", message: message, frequency: "14.074 MHz",
                         label: label, deadline: deadline)
        }
    }

    struct ContentState: Codable, Hashable {
        enum Phase: String, Codable {
            case cq, listen, call, wait, reply, report, closing, logged, failed, unknown
        }
        let phase: Phase
        let tx: Bool
        let call: String
        let message: String
        let frequency: String
        let label: String
        let deadline: Double
        var decoded: String? = nil
    }
}

@available(macOS 27.3, *)
extension FT8: ActivityAttributes {}
