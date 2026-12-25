import Observation
import PDFKit
import QuickLook
import SwiftUI
import WebKit

/// Takes the files tapped in replies to their viewer.
@MainActor @Observable
final class FileOpener {
    /// Whether the computer sends files at all: only then are they links.
    var isOn = false
    var file: FileLink?

    func open(_ file: FileLink) {
        Haptics.selection()
        self.file = file
    }
}

/// Replies in here link to their files.
struct OpensFiles: ViewModifier {
    let controller: SessionController
    @State private var opener = FileOpener()

    func body(content: Content) -> some View {
        content
            .environment(opener)
            .onChange(of: controller.sendsLinkedFiles, initial: true) { opener.isOn = $1 }
            .fullScreenCover(item: $opener.file) { FileViewer(link: $0, controller: controller) }
    }
}

/// The view that can search in itself, for a button outside it.
@MainActor
final class Finder {
    weak var view: UIView?

    func find() {
        let interaction = (view as? PDFView)?.findInteraction ?? (view as? WKWebView)?.findInteraction
        interaction?.presentFindNavigator(showingReplace: false)
    }
}

/// A file from the computer, in the viewer that suits it: a report as the
/// page it is, a PDF at its page, text at its line, the rest as the system
/// shows it.
private struct FileViewer: View {
    let link: FileLink
    let controller: SessionController

    private enum Shown {
        case page(String), pdf(PDFDocument), markdown([MarkdownBlock]), text([String]), preview
        /// Nothing here can draw it, but another app may.
        case unknown
    }

    @Environment(\.dismiss) private var dismiss
    @State private var file: URL?
    @State private var shown: Shown?
    @State private var problem: String?
    @State private var attempt = 0
    @State private var finder = Finder()

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background { Theme.screen.ignoresSafeArea() }
                .navigationTitle(link.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarLeading) {
                        if let file, shown != nil {
                            ShareLink(item: file)
                            if canSearch { Button("Find", systemImage: "magnifyingglass") { finder.find() } }
                        }
                    }
                    ToolbarItem(placement: .topBarTrailing) { DoneButton() }
                }
        }
        .task(id: attempt) { await load() }
    }

    @ViewBuilder
    private var content: some View {
        switch shown {
        case .page(let html):
            PageView(id: link.id, html: html, isInline: false, height: .constant(nil), finder: finder) { question in
                controller.draft = controller.draft.isEmpty ? question : controller.draft + "\n" + question
                dismiss()
            }
            .ignoresSafeArea(edges: .bottom)
        case .pdf(let document):
            PDFPages(document: document, page: link.page, finder: finder).ignoresSafeArea(edges: .bottom)
        case .markdown(let blocks):
            ScrollView {
                MarkdownDocument(blocks: blocks)
                    .textSelection(.enabled)
                    .frame(maxWidth: Metrics.readableWidth)
                    .padding(Metrics.margin)
                    .frame(maxWidth: .infinity)
            }
        case .text(let lines):
            TextLines(lines: lines, language: (link.name as NSString).pathExtension, line: link.line)
        case .preview:
            if let file { SystemPreview(file: file).ignoresSafeArea(edges: .bottom) }
        case .unknown:
            ContentUnavailableView {
                Label("No Preview", systemImage: "doc")
            } description: {
                Text("This iPhone can’t show this kind of file, but another app may.")
            } actions: {
                if let file { ShareLink("Share…", item: file).buttonStyle(.klein(.secondary, size: .small)) }
            }
        case nil:
            if let problem {
                ContentUnavailableView {
                    Label("Couldn’t Open It", systemImage: "doc")
                } description: {
                    Text(problem)
                } actions: {
                    Button("Try Again") { self.problem = nil; attempt += 1 }.buttonStyle(.klein(.secondary, size: .small))
                }
            } else {
                ProgressView().accessibilityLabel("Opening \(link.name)")
            }
        }
    }

    private var canSearch: Bool {
        shown != nil && (link.kind == .page || link.kind == .pdf)
    }

    private func load() async {
        guard shown == nil else { return }
        do {
            let file = try await LinkedFiles.load(link, from: controller)
            let shown = await Self.read(file, link.kind)
            guard !Task.isCancelled else { return }
            self.file = file
            self.shown = shown
        } catch {
            if !Task.isCancelled { problem = error.localizedDescription }
        }
    }

    /// Past this, text is handed to other apps: nobody reads that much here.
    private static let longest = 4_000_000

    private static func read(_ file: URL, _ kind: FileLink.Kind) async -> Shown {
        await Task.detached(priority: .userInitiated) { () -> Shown in
            func words() -> String? {
                let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard kind == .page || size <= longest, let data = try? Data(contentsOf: file), !data.prefix(8000).contains(0) else { return nil }
                return String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1)
            }
            switch kind {
            case .page:
                if let html = words() { return .page(html) }
            case .drawing:
                // No scripts run in a picture.
                if let data = try? Data(contentsOf: file), data.count <= longest {
                    return .page("<!doctype html><meta name=\"viewport\" content=\"width=device-width\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\"><style>body{margin:0;display:grid;place-items:center;min-height:90vh}img{width:100%;max-height:90vh;object-fit:contain}</style><img src=\"data:image/svg+xml;base64,\(data.base64EncodedString())\">")
                }
            case .pdf:
                if let document = PDFDocument(url: file) { return .pdf(document) }
            case .markdown:
                if let text = words() { return .markdown(Markdown.parse(text)) }
            case .preview:
                if await MainActor.run(body: { QLPreviewController.canPreview(file as NSURL) }) { return .preview }
            case .text:
                if let text = words() {
                    return .text(text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false).map(String.init))
                }
                if await MainActor.run(body: { QLPreviewController.canPreview(file as NSURL) }) { return .preview }
            }
            return .unknown
        }.value
    }
}

private struct PDFPages: UIViewRepresentable {
    let document: PDFDocument
    let page: Int?
    let finder: Finder

    func makeUIView(context: Context) -> PDFView {
        let view = PagedPDF()
        view.displayMode = .singlePageContinuous
        view.autoScales = true
        view.backgroundColor = .clear
        view.isFindInteractionEnabled = true
        view.document = document
        finder.view = view
        if let page { view.first = document.page(at: min(max(page, 1), max(document.pageCount, 1)) - 1) }
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {}

    /// It knows where its pages are only once it has a size.
    private final class PagedPDF: PDFView {
        var first: PDFPage?

        override func layoutSubviews() {
            super.layoutSubviews()
            guard let target = first, bounds.height > 0 else { return }
            first = nil
            DispatchQueue.main.async { [weak self] in self?.show(target) }
        }

        /// `go(to:)` alone stops a little past the page's top.
        private func show(_ page: PDFPage) {
            go(to: page)
            layoutIfNeeded()
            guard let scroll = subviews.lazy.compactMap({ $0 as? UIScrollView }).first else { return }
            let top = convert(page.bounds(for: displayBox), from: page).minY
            let last = max(0, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
            scroll.contentOffset.y = min(max(scroll.contentOffset.y + top - safeAreaInsets.top - 4, -scroll.adjustedContentInset.top), last)
        }
    }
}

/// Text with its line numbers, at the line the link names.
private struct TextLines: View {
    let lines: [String]
    let language: String
    let line: Int?
    @ScaledMetric(relativeTo: .footnote) private var digit: CGFloat = 8

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(lines.indices, id: \.self) { index in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(verbatim: "\(index + 1)")
                                .foregroundStyle(Theme.secondary)
                                .lineLimit(1)
                                .fixedSize()
                                .frame(minWidth: digit * CGFloat(String(lines.count).count), alignment: .trailing)
                                .accessibilityHidden(true)
                            Text(CodeBlock.highlight(lines[index].isEmpty ? " " : lines[index], language: language))
                                .foregroundStyle(Theme.label)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .font(.kleinCode(.footnote))
                        .padding(.vertical, 2)
                        .padding(.horizontal, 12)
                        .background { if index + 1 == line { Theme.quiet } }
                    }
                }
                .padding(.vertical, 8)
            }
            .onAppear {
                guard let line, lines.indices.contains(line - 1) else { return }
                proxy.scrollTo(line - 1, anchor: .center)
                DispatchQueue.main.async { proxy.scrollTo(line - 1, anchor: .center) }
            }
        }
    }
}

/// Pictures, films, sound and office files, as the system shows them.
private struct SystemPreview: UIViewControllerRepresentable {
    let file: URL

    func makeCoordinator() -> Source { Source(file) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Source: NSObject, QLPreviewControllerDataSource {
        private let file: URL
        init(_ file: URL) { self.file = file }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { file as NSURL }
    }
}
