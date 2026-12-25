import AVFoundation
import SwiftUI
import VisionKit

/// Pairs a computer: point the camera at the code it shows, or type the code.
struct PairView: View {
    /// Why a pairing link opened this; a later one replaces what is shown.
    let problem: String?
    /// Throws when the pairing can't be stored; the reason is shown here.
    let onPair: (Pairing) throws -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var code = ""
    @State private var said: String?
    @State private var connecting = false
    @State private var exchange: Task<Void, Never>?
    /// Read again on return from Settings, where it may have been granted.
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)

    init(problem: String?, onPair: @escaping (Pairing) throws -> Void) {
        self.problem = problem
        self.onPair = onPair
        _said = State(initialValue: problem)
    }

    private var hasCamera: Bool { DataScannerViewController.isSupported }
    private var scans: Bool { hasCamera && DataScannerViewController.isAvailable && access == .authorized }
    /// Black behind the permission question, as the camera will be.
    private var isDark: Bool { scans || (hasCamera && access == .notDetermined) }

    var body: some View {
        NavigationStack {
            ZStack {
                if scans {
                    QRCamera(onScan: scanned).ignoresSafeArea().accessibilityLabel("Camera, looking for a pairing code")
                } else if isDark {
                    Color.black.ignoresSafeArea()
                } else {
                    Theme.grouped.ignoresSafeArea()
                }
                if scans {
                    Viewfinder()
                        .stroke(.white, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                        .frame(maxWidth: 230, maxHeight: 230)
                        .aspectRatio(1, contentMode: .fit)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                } else if hasCamera, access == .denied || access == .restricted {
                    noCamera
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .floatingBar { panel }
            .navigationTitle("Pair a Computer")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarColorScheme(isDark ? .dark : nil, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .cancellationAction) { DoneButton() } }
        }
        .onDisappear { exchange?.cancel() }
        .task {
            guard hasCamera, access == .notDetermined else { return }
            _ = await AVCaptureDevice.requestAccess(for: .video)
            access = AVCaptureDevice.authorizationStatus(for: .video)
        }
        .onChange(of: scenePhase) { if scenePhase == .active { access = AVCaptureDevice.authorizationStatus(for: .video) } }
        // A bad link tapped while this is already up.
        .onChange(of: problem) { if let problem { said = problem } }
    }

    private var noCamera: some View {
        VStack(spacing: 6) {
            Text("Klein Can’t Use the Camera").font(.klein(.title3).weight(.semibold)).foregroundStyle(Theme.label)
            Text("Allow it in Settings, or enter the code below.").font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
            Button("Open Settings") {
                URL(string: UIApplication.openSettingsURLString).map { UIApplication.shared.open($0) }
            }
            .buttonStyle(.klein(.secondary, size: .small))
            .padding(.top, 8)
        }
        .multilineTextAlignment(.center)
        .padding(28)
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(scans ? "Scan the Code on Your Computer" : "Enter the Code on Your Computer")
                    .font(.klein(.headline))
                    .foregroundStyle(Theme.label)
                    .accessibilityAddTraits(.isHeader)
                Text("Open Klein there and choose Remote Access, or run klein serve. Both need Tailscale.")
                    .font(.klein(.subheadline))
                    .foregroundStyle(Theme.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            if let said { ProblemText(message: said) }
            HStack(spacing: 4) {
                TextField("Code or link", text: $code)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit(enter)
                    .privacySensitive()
                    .accessibilityLabel("Pairing code or link")
                Button(action: enter) {
                    if connecting {
                        ProgressView().controlSize(.small)
                    } else {
                        Label("Pair", systemImage: "arrow.right").labelStyle(.iconOnly)
                    }
                }
                .buttonStyle(.klein(.primary, size: .icon))
                .disabled(connecting || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("pair")
            }
            .padding(.leading, 18)
            .padding(.trailing, 3)
            .frame(minHeight: 50)
            .background(Theme.quiet, in: Capsule())
        }
        .padding(20)
        .glassPanel()
        .frame(maxWidth: 520)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity)
        .animation(.easeOut(duration: 0.2), value: said)
    }

    /// False for a code that didn't work: the camera looks again.
    private func scanned(_ text: String) -> Bool {
        guard let pairing = Pairing(string: text) else {
            said = "That isn’t a Klein pairing code this app can read."
            return false
        }
        Haptics.impact()
        return pair(pairing)
    }

    private func enter() {
        let text = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !connecting else { return }
        if let pairing = Pairing(string: text) {
            Haptics.impact()
            pair(pairing)
        } else if let decoded = TailscaleNet.decodePairCode(text) {
            Haptics.impact()
            said = nil
            connecting = true
            exchange = Task {
                defer { connecting = false }
                do {
                    let pairing = try await KleinClient.exchangePairCode(decoded)
                    // The page was closed: the reader changed their mind.
                    if !Task.isCancelled { pair(pairing) }
                } catch {
                    if Task.isCancelled { return }
                    said = (error as? LocalizedError)?.errorDescription ?? "Couldn’t reach that computer over Tailscale."
                }
            }
        } else {
            Haptics.failure()
            said = "That isn’t a pairing code. One looks like H7K4M-9P2RX, a link starts with klein://connect."
        }
    }

    @discardableResult
    private func pair(_ pairing: Pairing) -> Bool {
        do {
            try onPair(pairing)
            said = nil
            return true
        } catch {
            said = error.localizedDescription
            return false
        }
    }
}

/// Four corners around where the code goes.
private struct Viewfinder: Shape {
    func path(in rect: CGRect) -> Path {
        let radius: CGFloat = 32, arm: CGFloat = 20
        var path = Path()
        for (x, y, dx, dy) in [(rect.minX, rect.minY, 1.0, 1.0), (rect.maxX, rect.minY, -1, 1), (rect.maxX, rect.maxY, -1, -1), (rect.minX, rect.maxY, 1, -1)] {
            path.move(to: CGPoint(x: x, y: y + dy * (radius + arm)))
            path.addArc(tangent1End: CGPoint(x: x, y: y), tangent2End: CGPoint(x: x + dx * (radius + arm), y: y), radius: radius)
            path.addLine(to: CGPoint(x: x + dx * (radius + arm), y: y))
        }
        return path
    }
}

private struct QRCamera: UIViewControllerRepresentable {
    /// Whether it paired; a code that didn't is looked for again.
    let onScan: (String) -> Bool

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true
        )
        controller.delegate = context.coordinator
        try? controller.startScanning()
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) { context.coordinator.onScan = onScan }

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) { controller.stopScanning() }

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onScan: (String) -> Bool
        private var handled = false

        init(onScan: @escaping (String) -> Bool) { self.onScan = onScan }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !handled else { return }
            for case .barcode(let barcode) in addedItems {
                guard let text = barcode.payloadStringValue, text.hasPrefix("klein://") else { continue }
                handled = true
                // The reason stays up for a moment, then it looks again.
                if !onScan(text) { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.handled = false } }
                return
            }
        }
    }
}
