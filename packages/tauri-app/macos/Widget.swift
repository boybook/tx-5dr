import ActivityKit
import WidgetKit
import SwiftUI

@main struct RadioWidgets: WidgetBundle {
    var body: some Widget {
        if #available(macOS 27.3, *) { RadioWidget() }
    }
}

// Use the same outer edges for all expanded rows.
private enum ExpandedInsets {
    static let horizontal = 24.0
    static let vertical = 16.0
}

@available(macOS 27.3, *)
private extension FT8.ContentState {
    // The system can leave only a minimal presentation next to microphone privacy UI.
    var symbol: String {
        switch phase {
        case .cq: "antenna.radiowaves.left.and.right"
        case .listen: "headphones"
        case .call: "paperplane.fill"
        case .wait: "hourglass"
        case .reply: "arrowshape.turn.up.left.fill"
        case .report: "chart.bar.fill"
        case .closing: "flag.checkered"
        case .logged: "checkmark.rectangle.fill"
        case .failed: "exclamationmark.triangle.fill"
        case .unknown: "questionmark.diamond"
        }
    }
    var tint: Color {
        switch phase {
        case .reply, .logged: Color(red: 0.39, green: 0.94, blue: 0.75)
        case .unknown, .failed: .yellow
        default: tx ? Color(red: 1, green: 0.67, blue: 0.45) : Color(red: 0.5, green: 0.73, blue: 1)
        }
    }
    var direction: String {
        if [.unknown, .failed, .logged].contains(phase) { return "FT8" }
        return tx ? "TX FT8" : "RX FT8"
    }
    var icon: some View {
        Image(systemName: symbol).foregroundStyle(tint).accessibilityLabel("\(direction) \(label) \(call)")
    }
    // In CQ listening mode the compact trailing value is a band, not a peer.
    var title: String { phase == .listen && !message.isEmpty ? message : call }
    var header: String {
        if phase == .listen && call != title && !frequency.isEmpty {
            return "\(call) · \(frequency)"
        }
        return frequency.isEmpty && phase == .listen && call != title ? call : frequency
    }
    var leading: some View {
        HStack(spacing: 6) { icon; Text(direction) }
            .font(.system(size: 13, weight: .medium)).lineLimit(1)
    }
    var trailing: some View {
        Text(header).font(.system(size: 13, weight: .medium)).monospacedDigit()
            .lineLimit(1).minimumScaleFactor(0.8)
    }
    var detail: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Text(title).font(.system(size: 22, weight: .bold, design: .monospaced))
                    .lineLimit(1).minimumScaleFactor(0.75).truncationMode(.middle)
                Spacer(minLength: 0)
                Text(label).font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(tint).fixedSize()
            }
            if let decoded, phase == .listen || phase == .wait {
                Text(decoded).font(.system(size: 14)).monospacedDigit()
                    .foregroundStyle(.primary.opacity(0.8)).lineLimit(1).minimumScaleFactor(0.8)
                    .frame(height: 19, alignment: .leading)
            } else if !message.isEmpty && message != title {
                Text(message).font(.system(size: 15, design: .monospaced))
                    .foregroundStyle(.primary.opacity(0.8)).lineLimit(1).minimumScaleFactor(0.8)
                    .frame(height: 19, alignment: .leading)
            }
            if deadline > 0 {
                let end = Date(timeIntervalSince1970: deadline / 1000)
                let slot = end.addingTimeInterval(-15)...end
                HStack(spacing: 10) {
                    ProgressView(timerInterval: slot, countsDown: true) {
                        EmptyView()
                    } currentValueLabel: {
                        EmptyView()
                    }.progressViewStyle(.linear).tint(tint)
                    Text(timerInterval: slot, countsDown: true, showsHours: false)
                        .font(.system(size: 13, weight: .medium)).monospacedDigit()
                        .multilineTextAlignment(.trailing).frame(width: 40, alignment: .trailing)
                }
            }
        }
    }
}

@available(macOS 27.3, *)
struct RadioWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FT8.self) { context in
            VStack(spacing: 8) {
                HStack { context.state.leading; Spacer(); context.state.trailing }
                    .padding(.horizontal, 9).padding(.top, 8)
                context.state.detail.padding(.horizontal, 9)
            }.padding(8)
        } dynamicIsland: { context in
            let s = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { s.leading }
                DynamicIslandExpandedRegion(.trailing) { s.trailing }
                DynamicIslandExpandedRegion(.bottom) { s.detail }
            } compactLeading: {
                HStack(spacing: 4) { s.icon; Text(s.label) }.foregroundStyle(s.tint)
                    .font(.system(size: 13, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.75)
            } compactTrailing: {
                Text(s.call).font(.system(size: 13, weight: .semibold, design: .monospaced))
                    .lineLimit(1).minimumScaleFactor(0.75).truncationMode(.middle)
            } minimal: { s.icon }
            .contentMargins(.horizontal, ExpandedInsets.horizontal, for: .expanded)
            .contentMargins(.vertical, ExpandedInsets.vertical, for: .expanded)
        }
    }
}
