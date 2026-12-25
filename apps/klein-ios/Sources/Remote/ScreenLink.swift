import AVFoundation
import Foundation

/// The media socket of one open screen: video down, input up. Separate from
/// `KleinClient`, so a busy chat never holds up a key.
final class ScreenLink: @unchecked Sendable {
    /// Called off the main thread, in order.
    private let onVideo: @Sendable (Data) -> Void
    private let onEvent: @MainActor @Sendable (RemoteEvent) -> Void
    private let onClose: @MainActor @Sendable () -> Void
    private let session: URLSession
    private let task: URLSessionWebSocketTask
    private let lock = NSLock()
    private var closed = false
    private var unsent = 0

    /// `wss://host:port/prefix/ws` to the same server's screen path.
    static func url(server: String) -> URL? {
        guard var parts = URLComponents(string: server), parts.scheme?.lowercased() == "wss" else { return nil }
        var base = parts.percentEncodedPath
        if base.hasSuffix(Wire.wsPath) { base.removeLast(Wire.wsPath.count) }
        while base.hasSuffix("/") { base.removeLast() }
        parts.percentEncodedPath = base + RemoteWire.path
        parts.query = nil
        return parts.url
    }

    init(
        url: URL, ticket: String, fingerprint: String?,
        onVideo: @escaping @Sendable (Data) -> Void,
        onEvent: @escaping @MainActor @Sendable (RemoteEvent) -> Void,
        onClose: @escaping @MainActor @Sendable () -> Void
    ) {
        self.onVideo = onVideo
        self.onEvent = onEvent
        self.onClose = onClose
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = 30
        configuration.networkServiceType = .responsiveAV
        session = URLSession(configuration: configuration, delegate: SocketDelegate(fingerprint: fingerprint), delegateQueue: nil)
        var request = URLRequest(url: url)
        request.setValue("Bearer \(ticket)", forHTTPHeaderField: "Authorization")
        task = session.webSocketTask(with: request)
        // A keyframe of a large display, with room to spare.
        task.maximumMessageSize = 32 * 1024 * 1024
        task.resume()
        receive()
    }

    /// The link is behind: leave out what the next message replaces anyway.
    var isCongested: Bool { lock.withLock { unsent > 6 } }

    func send(_ message: RemoteMessage) {
        lock.withLock { unsent += 1 }
        task.send(.string(message.json)) { [weak self] error in
            guard let self else { return }
            lock.withLock { self.unsent -= 1 }
            if error != nil { finish() }
        }
    }

    /// Ends it from here; `onClose` isn't called.
    func close() {
        guard lock.withLock({ defer { closed = true }; return !closed }) else { return }
        task.cancel(with: .normalClosure, reason: nil)
        session.finishTasksAndInvalidate()
    }

    private func receive() {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(.data(let data)):
                onVideo(data)
                receive()
            case .success(.string(let text)):
                if let event = try? JSONDecoder().decode(RemoteEvent.self, from: Data(text.utf8)), event != .unknown {
                    let onEvent = onEvent
                    DispatchQueue.main.async { MainActor.assumeIsolated { onEvent(event) } }
                }
                receive()
            case .success:
                receive()
            case .failure:
                finish()
            }
        }
    }

    private func finish() {
        guard lock.withLock({ defer { closed = true }; return !closed }) else { return }
        session.invalidateAndCancel()
        let onClose = onClose
        DispatchQueue.main.async { MainActor.assumeIsolated { onClose() } }
    }
}

/// Wire frames to the display layer, off the main thread. Outlives a link, so
/// the last picture stays up while the next one is made.
final class ScreenVideo: @unchecked Sendable {
    let layer: AVSampleBufferDisplayLayer
    /// A frame went to the display (or had to be left out): the host may send more.
    var onAck: @Sendable (UInt32) -> Void = { _ in }
    /// The decoder lost its place.
    var onRefresh: @Sendable () -> Void = {}
    /// The first frame since `reset`, on the main thread.
    var onPicture: @MainActor @Sendable () -> Void = {}

    private let renderer: AVSampleBufferVideoRenderer
    private let queue = DispatchQueue(label: "com.yvescomputer.klein.screen", qos: .userInteractive)
    private var format: CMVideoFormatDescription?
    private var parameters: (Data, Data)?
    private var needsKeyframe = true
    private var askedAt = 0.0
    private var hasPicture = false

    @MainActor
    init() {
        layer = AVSampleBufferDisplayLayer()
        layer.videoGravity = .resize
        renderer = layer.sampleBufferRenderer
    }

    /// A new link: whatever comes next stands on its own.
    func reset() {
        queue.async { [self] in
            needsKeyframe = true
            hasPicture = false
        }
    }

    /// Coming back from the background, where the system takes the decoder away.
    func recover() {
        queue.async { [self] in
            if renderer.requiresFlushToResumeDecoding || renderer.status == .failed { renderer.flush() }
            needsKeyframe = true
            ask()
        }
    }

    func receive(_ bytes: Data) {
        queue.async { [self] in
            guard let frame = RemoteVideoFrame(bytes) else { return }
            show(frame)
            // Acknowledged either way, or a lost frame would stop the rest.
            onAck(frame.seq)
        }
    }

    private func show(_ frame: RemoteVideoFrame) {
        if renderer.status == .failed || renderer.requiresFlushToResumeDecoding {
            renderer.flush()
            needsKeyframe = true
        }
        if needsKeyframe, !frame.keyframe { return ask() }
        let unit = AnnexB(frame.data)
        if let sps = unit.sps, let pps = unit.pps, format == nil || parameters?.0 != sps || parameters?.1 != pps {
            format = Self.describe(sps: sps, pps: pps)
            parameters = (sps, pps)
        }
        guard let format, let sample = Self.sample(unit.sample, format: format, keyframe: frame.keyframe) else { return ask() }
        needsKeyframe = false
        renderer.enqueue(sample)
        if !hasPicture {
            hasPicture = true
            let onPicture = onPicture
            DispatchQueue.main.async { MainActor.assumeIsolated { onPicture() } }
        }
    }

    private func ask() {
        let now = CACurrentMediaTime()
        guard now - askedAt > 0.5 else { return }
        askedAt = now
        onRefresh()
    }

    private static func describe(sps: Data, pps: Data) -> CMVideoFormatDescription? {
        var format: CMVideoFormatDescription?
        sps.withUnsafeBytes { spsBytes in
            pps.withUnsafeBytes { ppsBytes in
                guard let spsBase = spsBytes.bindMemory(to: UInt8.self).baseAddress,
                      let ppsBase = ppsBytes.bindMemory(to: UInt8.self).baseAddress else { return }
                _ = CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: nil, parameterSetCount: 2, parameterSetPointers: [spsBase, ppsBase],
                    parameterSetSizes: [sps.count, pps.count], nalUnitHeaderLength: 4, formatDescriptionOut: &format
                )
            }
        }
        return format
    }

    private static func sample(_ data: Data, format: CMVideoFormatDescription, keyframe: Bool) -> CMSampleBuffer? {
        guard !data.isEmpty else { return nil }
        var block: CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: data.count, blockAllocator: nil, customBlockSource: nil,
            offsetToData: 0, dataLength: data.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
        ) == noErr, let block else { return nil }
        let copied = data.withUnsafeBytes {
            CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: data.count)
        }
        guard copied == noErr else { return nil }
        var sample: CMSampleBuffer?
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .invalid, decodeTimeStamp: .invalid)
        var size = data.count
        guard CMSampleBufferCreateReady(
            allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample
        ) == noErr, let sample else { return nil }
        if let all = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) as? [NSMutableDictionary],
           let attachments = all.first {
            attachments[kCMSampleAttachmentKey_DisplayImmediately] = true
            if !keyframe { attachments[kCMSampleAttachmentKey_NotSync] = true }
        }
        return sample
    }
}
