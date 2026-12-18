import Foundation

@main struct Contract {
    static func main() throws {
        precondition(IslandHardware.eligible(model: "Mac17,10", builtInActive: true))
        precondition(!IslandHardware.eligible(model: "Mac17,10", builtInActive: false))
        precondition(!IslandHardware.eligible(model: "Mac17,6", builtInActive: true))
        precondition(!IslandHardware.eligible(model: "", builtInActive: true))
        print("Active internal island display:", IslandHardware.available)
        let demo = FT8.demoFrames(start: Date(timeIntervalSince1970: 100))
        precondition(demo.map(\.phase) == [.cq, .reply, .report, .closing, .logged])
        precondition(demo.allSatisfy { $0.deadline == 115000 && $0.call == "DEMO" && !$0.message.isEmpty && $0.message != $0.call })
        precondition(Set(demo.map(\.message)).count == demo.count)
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let frames = try JSONDecoder().decode([FT8.ContentState].self, from: data)
        precondition(frames.count == 10 && Set(frames.map { $0.phase.rawValue }).count == 10)
        precondition(frames[1].decoded != nil && frames[0].decoded == nil)
    }
}
