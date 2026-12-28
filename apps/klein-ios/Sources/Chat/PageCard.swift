import SwiftUI
import WebKit

/// A page the agent drew, alive in the thread and as tall as it needs to be.
struct PageCard: View {
    let media: ReplyMedia
    let controller: SessionController

    @State private var html: String?
    @State private var failed = false
    @State private var height: CGFloat?
    @State private var attempt = 0
    @State private var isOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let html {
                PageView(id: media.id, html: html, isInline: true, height: $height, ask: ask)
                    .frame(height: height ?? PageView.heights[media.id] ?? 240)
                    // Clear until it has drawn itself, which can take a moment.
                    .background {
                        RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous)
                            .fill(Theme.quieter)
                            .opacity(height == nil ? 1 : 0)
                    }
                    .accessibilityLabel(media.title)
            } else {
                RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous)
                    .fill(Theme.quieter)
                    .frame(height: PageView.heights[media.id] ?? 240)
                    .overlay {
                        if failed {
                            Button("Try Again") { attempt += 1 }.buttonStyle(.klein(.plain, size: .small))
                        } else {
                            ProgressView()
                        }
                    }
            }
            HStack {
                Text(media.title).font(.klein(.subheadline)).foregroundStyle(Theme.label)
                Spacer(minLength: 8)
                Button("Open Full Screen", systemImage: "arrow.up.left.and.arrow.down.right") { isOpen = true }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.klein(.plain, size: .icon))
                    .padding(.trailing, -10)
                    .disabled(html == nil)
            }
        }
        .accessibilityIdentifier("page")
        .task(id: "\(attempt) \(controller.connectionStatus == .connected)") { await load() }
        .fullScreenCover(isPresented: $isOpen) {
            if let html {
                NavigationStack {
                    PageView(id: media.id, html: html, isInline: false, height: .constant(nil)) {
                        isOpen = false
                        ask($0)
                    }
                    .padding(.horizontal, Metrics.margin)
                    .ignoresSafeArea(edges: .bottom)
                    .background { Theme.screen.ignoresSafeArea() }
                    .navigationTitle(media.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
                }
            }
        }
    }

    private func load() async {
        guard html == nil else { return }
        let files = MediaFiles.shared
        guard files.file(media) != nil || controller.connectionStatus == .connected else { return }
        failed = false
        do {
            let file = try await files.load(media, from: controller)
            html = try await Task.detached { try String(contentsOf: file, encoding: .utf8) }.value
        } catch {
            failed = !Task.isCancelled
        }
    }

    /// A question the page asks on the reader's behalf goes in the composer,
    /// for them to send.
    private func ask(_ question: String) {
        controller.draft = controller.draft.isEmpty ? question : controller.draft + "\n" + question
    }
}

/// What a page asked to be remembered, such as a filter that was set.
private enum PageMemory {
    private static let folder = FileManager.default
        .urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("PageMemory", isDirectory: true)

    static func recall(_ id: String) -> String? {
        UUID(uuidString: id).flatMap { try? String(contentsOf: folder.appendingPathComponent($0.uuidString), encoding: .utf8) }
    }

    static func keep(_ state: String, for id: String) {
        guard let id = UUID(uuidString: id), state.utf8.count <= 100_000 else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? Data(state.utf8).write(to: folder.appendingPathComponent(id.uuidString))
    }
}

/// The page itself, cut off from everything: no storage, no way to leave, and
/// the limits the computer wrote into it. It hears the theme, and says how
/// tall it is and which link was tapped.
struct PageView: UIViewRepresentable {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @ScaledMetric(relativeTo: .body) private var textSize: CGFloat = 15

    /// How tall each page was, so it takes its room at once when it returns.
    static var heights: [String: CGFloat] = [:]

    let id: String
    let html: String
    let isInline: Bool
    @Binding var height: CGFloat?
    var finder: Finder?
    let ask: (String) -> Void

    /// Runs apart from the page's own scripts, which can't reach `klein`.
    private static let ears = """
    addEventListener("message", ({ data }) => {
      if (!data || data.kleinViz !== 1 || !["ready", "size", "open", "followup", "state"].includes(data.type)) return;
      webkit.messageHandlers.klein.postMessage({
        type: data.type, height: Number(data.height) || 0, text: data.type === "state" ? JSON.stringify(data.state ?? null) : String(data.href || data.prompt || ""),
        tapped: !navigator.userActivation || navigator.userActivation.isActive
      });
    });
    """

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.ears, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        configuration.userContentController.addUserScript(
            WKUserScript(source: Typeface.pageScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: "klein")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = !isInline
        if !isInline { view.scrollView.contentInset = UIEdgeInsets(top: 12, left: 0, bottom: 24, right: 0) }
        view.allowsLinkPreview = false
        view.isFindInteractionEnabled = !isInline
        finder?.view = view
        context.coordinator.view = view
        view.loadHTMLString(html, baseURL: nil)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.dress("theme")
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        // The controller holds on to its handler otherwise.
        view.configuration.userContentController.removeScriptMessageHandler(forName: "klein", contentWorld: .defaultClient)
    }

    /// The colours a page may ask for, from the theme in use.
    private var theme: String {
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        func css(_ color: UIColor) -> String {
            var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
            color.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
            let part = { (value: CGFloat) in Int((min(max(value, 0), 1) * 255).rounded()) }
            return "rgb(\(part(r)) \(part(g)) \(part(b)) / \(Int((a * 100).rounded()))%)"
        }
        func css(_ color: Color) -> String { css(UIColor(color)) }
        let label = css(Theme.label), quiet = css(Theme.quiet), line = css(Theme.separator), tint = css(Theme.tint)
        var vars = [
            "background": css(Theme.screen), "foreground": label, "muted-foreground": css(Theme.secondary), "muted": quiet,
            "card": css(Theme.quieter), "card-foreground": label, "popover": css(Theme.screen), "popover-foreground": label,
            "border": line, "input": line, "ring": tint, "primary": css(Theme.fill), "primary-foreground": css(Theme.onFill),
            "secondary": quiet, "secondary-foreground": label, "accent": quiet, "accent-foreground": label,
            "destructive": css(Theme.red), "blue": tint, "green": css(Theme.green), "red": css(Theme.red),
            "orange": css(UIColor.systemOrange), "purple": css(UIColor.systemPurple), "yellow": css(UIColor.systemYellow), "teal": css(UIColor.systemTeal),
            "font-sans": "\"Geist Klein\", -apple-system, sans-serif", "font-mono": "\"Geist Mono Klein\", ui-monospace, monospace",
            "font-size-base": "\(Int(textSize.rounded()))px",
        ]
        for (index, name) in ["blue", "orange", "teal", "purple", "yellow", "red"].enumerated() { vars["viz-series-\(index + 1)"] = vars[name] }
        let whole: [String: Any] = ["dark": scheme == .dark, "vars": vars]
        return (try? JSONSerialization.data(withJSONObject: whole, options: .sortedKeys)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var parent: PageView
        weak var view: WKWebView?
        private var worn: String?

        init(_ parent: PageView) { self.parent = parent }

        /// Tells the page the theme: to begin with, and when it changes.
        func dress(_ type: String) {
            let theme = parent.theme
            if type == "theme" { guard let worn, worn != theme else { return } }
            worn = theme
            view?.evaluateJavaScript("window.postMessage({ kleinViz: 1, type: \"\(type)\", theme: \(theme), state: \(PageMemory.recall(parent.id) ?? "null") }, \"*\")")
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            let text = body["text"] as? String ?? ""
            switch type {
            case "ready":
                dress("init")
            case "size":
                guard parent.isInline, let said = body["height"] as? Double, said.isFinite, said > 0 else { return }
                // Made for a wider screen, one can get long here. None is cut off.
                let height = min(6000, max(24, CGFloat(said)))
                PageView.heights[parent.id] = height
                if parent.height != height { parent.height = height }
            case "state":
                PageMemory.keep(text, for: parent.id)
            case "open" where body["tapped"] as? Bool == true:
                if let url = URL(string: text), MarkdownInline.isWebLink(url) { parent.openURL(url) }
            case "followup" where body["tapped"] as? Bool == true:
                if !text.isEmpty { parent.ask(String(text.prefix(4000))) }
            default:
                break
            }
        }

        /// The page stays where it is, but may go to a place in itself.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let target = action.request.url?.absoluteString ?? ""
            decisionHandler((action.navigationType == .other && target == "about:blank") || target.hasPrefix("about:blank#") ? .allow : .cancel)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            worn = nil
            webView.loadHTMLString(parent.html, baseURL: nil)
        }
    }
}
