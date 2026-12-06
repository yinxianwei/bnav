import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

final class DiscardOutput: NSObject, SCStreamOutput {
    func stream(
        _ stream: SCStream,
        didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
        of type: SCStreamOutputType
    ) {}
}

func findTargetWindow(pid: pid_t) async throws -> SCWindow? {
    let content = try await SCShareableContent.excludingDesktopWindows(
        false,
        onScreenWindowsOnly: true
    )
    return content.windows.first { win in
        win.owningApplication?.processID == pid &&
        win.frame.width > 100 &&
        win.frame.height > 100
    }
}

guard CommandLine.arguments.count >= 2, let targetPid = pid_t(CommandLine.arguments[1]) else {
    fputs("Usage: bnav-indicator <chrome-pid>\n", stderr)
    exit(2)
}

var activeStream: SCStream?
let outputHandler = DiscardOutput()
let queue = DispatchQueue(label: "bnav.indicator.stream")

signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let sigintSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
let sigtermSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)

func shutdown(_ code: Int32 = 0) {
    if let stream = activeStream {
        Task {
            try? await stream.stopCapture()
            exit(code)
        }
    } else {
        exit(code)
    }
}

sigintSrc.setEventHandler { shutdown(0) }
sigtermSrc.setEventHandler { shutdown(0) }
sigintSrc.resume()
sigtermSrc.resume()

Task {
    do {
        var targetWindow: SCWindow?
        for _ in 0..<20 {
            if let win = try? await findTargetWindow(pid: targetPid) {
                targetWindow = win
                break
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }

        guard let window = targetWindow else {
            fputs("bnav-indicator: no visible window found for pid \(targetPid)\n", stderr)
            exit(1)
        }

        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        config.width = 64
        config.height = 64
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        config.showsCursor = false

        let stream = SCStream(filter: filter, configuration: config, delegate: nil)
        try stream.addStreamOutput(outputHandler, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        activeStream = stream

        // Exit automatically if target Chrome process terminates
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 2, repeating: 2)
        timer.setEventHandler {
            if kill(targetPid, 0) != 0 {
                shutdown(0)
            }
        }
        timer.resume()
    } catch {
        fputs("bnav-indicator: \(error.localizedDescription)\n", stderr)
        exit(1)
    }
}

dispatchMain()
