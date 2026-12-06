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

func captureWindowToPng(pid: pid_t, outPath: String) async throws {
    guard let window = try await findTargetWindow(pid: pid) else {
        throw NSError(
            domain: "bnav-indicator",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "No visible window found for pid \(pid)"]
        )
    }

    let scale = await MainActor.run { NSScreen.main?.backingScaleFactor ?? 2.0 }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width * scale)
    config.height = Int(window.frame.height * scale)
    config.showsCursor = false

    let image = try await SCScreenshotManager.captureImage(
        contentFilter: filter,
        configuration: config
    )
    let rep = NSBitmapImageRep(cgImage: image)
    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        throw NSError(
            domain: "bnav-indicator",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"]
        )
    }
    try pngData.write(to: URL(fileURLWithPath: outPath))
}

let _ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)

let args = CommandLine.arguments

if args.count >= 2 && args[1] == "--frontmost" {
    if let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier {
        print(pid)
    }
    exit(0)
}

if args.count >= 3 && args[1] == "--activate" {
    if let rPid = pid_t(args[2]) {
        if #available(macOS 14.0, *) {
            NSRunningApplication(processIdentifier: rPid)?.activate()
        } else {
            NSRunningApplication(processIdentifier: rPid)?.activate(options: [.activateIgnoringOtherApps])
        }
    }
    exit(0)
}

if args.count >= 4 && args[1] == "--shot" {
    guard let targetPid = pid_t(args[2]) else {
        fputs("Usage: bnav-indicator --shot <chrome-pid> <output-png>\n", stderr)
        exit(2)
    }
    let outPath = args[3]
    Task {
        do {
            try await captureWindowToPng(pid: targetPid, outPath: outPath)
            exit(0)
        } catch {
            fputs("bnav-indicator: \(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }
    dispatchMain()
}

guard args.count >= 2, let targetPid = pid_t(args[1]) else {
    fputs("Usage: bnav-indicator <chrome-pid> | --shot <chrome-pid> <output-png> | --frontmost | --activate <pid>\n", stderr)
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
