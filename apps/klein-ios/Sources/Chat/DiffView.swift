import SwiftUI

extension EnvironmentValues {
    /// The folder a thread works in. Paths inside it are said without it.
    @Entry var projectFolder: String?
}

/// The files a turn changed, or an agent wants to change.
struct ChangesSheet: View {
    let changes: [FileChange]
    let folder: String?

    var body: some View {
        let files = ChangedFile.gather(changes)
        NavigationStack {
            DiffView(files: files, isFirstPage: true)
                .navigationTitle(files.count == 1 ? "1 File" : "\(files.count) Files")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { DoneButton() } }
        }
        .environment(\.projectFolder, folder)
        .readingSheet()
    }
}

/// Every file on one page, one after the other, each under its name. Lines
/// have their numbers and wrap, so nothing is cut off at the side.
struct DiffView: View {
    let files: [ChangedFile]
    /// Nothing leads back from it, so the corner on that side is free.
    var isFirstPage = false
    @Environment(\.projectFolder) private var folder
    @State private var lines: [String: [DiffLine]] = [:]
    @State private var folded: Set<String> = []

    /// A longer file is folded at first, so that it doesn't bury the next one.
    private static let long = 400

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                    ForEach(files) { file in
                        Section {
                            if !folded.contains(file.id) { content(of: file) }
                        } header: {
                            header(file)
                        }
                    }
                }
                .padding(.bottom, 24)
            }
            .toolbar {
                ToolbarItem(placement: isFirstPage ? .topBarLeading : .topBarTrailing) {
                    Menu("Files", systemImage: "ellipsis") { menu(proxy) }
                        .accessibilityIdentifier("diff-menu")
                }
            }
        }
        .solidBar()
        .task(id: files) {
            let files = files
            let parsed = await Task.detached(priority: .userInitiated) {
                Dictionary(files.map { ($0.id, $0.diff.map(DiffLine.parse) ?? []) }, uniquingKeysWith: { first, _ in first })
            }.value
            guard !Task.isCancelled else { return }
            if lines.isEmpty, files.count > 1 { folded = Set(parsed.filter { $0.value.count > Self.long }.keys) }
            lines = parsed
        }
    }

    @ViewBuilder
    private func menu(_ proxy: ScrollViewProxy) -> some View {
        if files.count > 1 {
            Section("Go To") {
                ForEach(files) { file in
                    Button(file.name) {
                        folded.remove(file.id)
                        withAnimation { proxy.scrollTo(file.id, anchor: .top) }
                    }
                }
            }
            let isFolded = folded.count == files.count
            Button(isFolded ? "Unfold All" : "Fold All", systemImage: isFolded ? "rectangle.expand.vertical" : "rectangle.compress.vertical") {
                withAnimation(.snappy(duration: 0.24)) { folded = isFolded ? [] : Set(files.map(\.id)) }
            }
            Button("Copy All Diffs", systemImage: "square.on.square") {
                UIPasteboard.general.string = files.compactMap(\.diff).joined(separator: "\n")
            }
        } else if let file = files.first {
            copying(file)
        }
    }

    @ViewBuilder
    private func copying(_ file: ChangedFile) -> some View {
        Button("Copy Path", systemImage: "folder") { UIPasteboard.general.string = file.path }
        if let diff = file.diff {
            Button("Copy Diff", systemImage: "square.on.square") { UIPasteboard.general.string = diff }
        }
    }

    private func header(_ file: ChangedFile) -> some View {
        let isOpen = !folded.contains(file.id)
        return Button {
            Haptics.selection()
            withAnimation(.snappy(duration: 0.24)) {
                if isOpen { folded.insert(file.id) } else { folded.remove(file.id) }
            }
        } label: {
            HStack(spacing: 12) {
                FileRow(file: file)
                Chevron(open: isOpen)
            }
            .padding(.horizontal, Metrics.margin)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.kleinContent)
        .contextMenu { copying(file) }
        // Its lines pass under it.
        .background(Theme.screen)
        .overlay(alignment: .bottom) { Divider() }
        .accessibilityValue(isOpen ? "Open" : "Folded")
        .id(file.id)
    }

    @ViewBuilder
    private func content(of file: ChangedFile) -> some View {
        if let lines = lines[file.id] {
            if lines.isEmpty {
                Text(file.kind == "rename" ? "Only its name changed." : "The agent didn’t say what changed in it.")
                    .font(.klein(.subheadline))
                    .foregroundStyle(Theme.secondary)
                    .padding(Metrics.margin)
            } else {
                let digits = String(lines.reduce(0) { max($0, $1.number ?? 0) }).count
                let language = (file.name as NSString).pathExtension
                ForEach(lines) { DiffLineRow(line: $0, language: language, digits: digits) }
                Color.clear.frame(height: 14)
            }
        }
    }
}

private struct DiffLineRow: View {
    let line: DiffLine
    let language: String
    let digits: Int
    @ScaledMetric(relativeTo: .footnote) private var digit: CGFloat = 8

    var body: some View {
        if line.kind == .gap {
            Text(line.text.isEmpty ? " " : line.text)
                .font(.kleinCode(.caption))
                .foregroundStyle(Theme.secondary)
                .lineLimit(1)
                .padding(.leading, 12 + digit * CGFloat(digits) + 24)
                .padding(.trailing, 12)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.quieter)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(verbatim: line.number.map(String.init) ?? "")
                    .foregroundStyle(tint ?? Theme.secondary)
                    .lineLimit(1)
                    .fixedSize()
                    .frame(width: digit * CGFloat(digits), alignment: .trailing)
                Text(verbatim: sign).foregroundStyle(tint ?? Theme.secondary).frame(width: 24)
                // What wraps stays under its own first letter.
                Text(CodeBlock.highlight(code.isEmpty ? " " : code, language: language, cacheResult: false))
                    .foregroundStyle(Theme.label)
                    .textSelection(.enabled)
                    .padding(.leading, digit * CGFloat(min(line.text.count - code.count, 24)))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.kleinCode(.footnote))
            .padding(.leading, 12)
            .padding(.trailing, 12)
            .padding(.vertical, 2)
            .background(tint?.opacity(0.13) ?? .clear)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([said, line.number.map { "line \($0)" }, line.text].compactMap(\.self).joined(separator: ", "))
        }
    }

    private var code: String { String(line.text.drop { $0 == " " }) }

    private var tint: Color? {
        switch line.kind {
        case .added: Theme.green
        case .removed: Theme.red
        case .same, .gap: nil
        }
    }

    private var sign: String { line.kind == .added ? "+" : line.kind == .removed ? "−" : "" }
    private var said: String? { line.kind == .added ? "Added" : line.kind == .removed ? "Removed" : nil }
}

struct FileRow: View {
    let file: ChangedFile
    @Environment(\.projectFolder) private var project

    var body: some View {
        let folder = file.folder(in: project)
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(file.name).foregroundStyle(Theme.label).lines(1).truncationMode(.middle)
                if !folder.isEmpty {
                    Text(folder).font(.klein(.footnote)).foregroundStyle(Theme.secondary).lineLimit(1).truncationMode(.head)
                }
            }
            Spacer(minLength: 8)
            if let verb = file.verb { Text(verb).font(.klein(.footnote)).foregroundStyle(Theme.secondary) }
            LineCount(added: file.added, removed: file.removed)
        }
    }
}

extension View {
    /// Half a page that can be pulled up to a whole one. It isn't glass: small
    /// print over what shows through is hard to read.
    func readingSheet() -> some View {
        presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationBackground { Theme.screen }
    }
}
