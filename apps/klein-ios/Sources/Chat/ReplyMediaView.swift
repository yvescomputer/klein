import AVFoundation
import QuickLook
import SwiftUI

/// What belongs under a reply: pictures and videos the agent showed, pages it
/// drew, and small the pictures it looked at on the way. A tap opens the
/// system's own viewer, to zoom, page through, save and share.
struct ReplyMediaView: View {
    let media: [ReplyMedia]
    let controller: SessionController

    @State private var opened: URL?
    /// What the viewer pages through.
    @State private var files: [URL] = []

    var body: some View {
        let shown = media.filter { $0.seen != true }, seen = media.filter { $0.seen == true }
        VStack(alignment: .leading, spacing: 20) {
            ForEach(Self.groups(shown)) { group in
                if group.items.count > 1 {
                    PictureStrip(media: group.items, height: 280, labels: true, controller: controller, open: open)
                } else if group.items[0].kind == .page {
                    PageCard(media: group.items[0], controller: controller)
                } else {
                    Single(media: group.items[0], controller: controller) { open(group.items[0], $0) }
                }
            }
            if !seen.isEmpty {
                PictureStrip(media: seen, height: 104, labels: false, controller: controller, open: open)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Images it looked at")
            }
        }
        .padding(.bottom, 24)
        .quickLookPreview($opened, in: files)
    }

    private func open(_ item: ReplyMedia, _ file: URL) {
        Haptics.selection()
        files = media.filter { $0.kind != .page }.compactMap { $0.id == item.id ? file : MediaFiles.shared.file($0) }
        opened = file
    }

    private struct Group: Identifiable {
        var items: [ReplyMedia]
        var id: String { items[0].id }
    }

    /// Pictures shown one after the other share a strip, unless one has more
    /// to say than fits under it there.
    private static func groups(_ media: [ReplyMedia]) -> [Group] {
        var groups: [Group] = []
        func fits(_ item: ReplyMedia) -> Bool { item.kind == .image && item.caption.count <= 80 }
        for item in media {
            if let last = groups.last?.items.last, fits(last), fits(item) {
                groups[groups.count - 1].items.append(item)
            } else {
                groups.append(Group(items: [item]))
            }
        }
        return groups
    }
}

/// One picture or video, as wide as the text and no larger than it is.
private struct Single: View {
    let media: ReplyMedia
    let controller: SessionController
    let open: (URL) -> Void
    @State private var found: CGFloat?

    private static let tallest: CGFloat = 460

    var body: some View {
        let aspect = media.aspect.map { CGFloat($0) } ?? found ?? (media.kind == .video ? 16 / 9 : 4 / 3)
        VStack(alignment: .leading, spacing: 8) {
            Tile(media: media, side: 1600, controller: controller, found: $found, open: open)
                .aspectRatio(max(aspect, 0.2), contentMode: .fit)
                .frame(maxWidth: min(Self.tallest * aspect, media.width.map { max($0, Metrics.target) } ?? .infinity), maxHeight: Self.tallest)
            Caption(media: media)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Several side by side, from edge to edge of the page.
private struct PictureStrip: View {
    let media: [ReplyMedia]
    let height: CGFloat
    let labels: Bool
    let controller: SessionController
    let open: (ReplyMedia, URL) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Group {
                // A lazy stack is as tall as its first item, which cuts off a
                // longer name further along. Only looked-at images are many.
                if labels { HStack(alignment: .top, spacing: 12) { items } } else { LazyHStack(spacing: 8) { items } }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.viewAligned)
        .contentMargins(.horizontal, Metrics.margin, for: .scrollContent)
        .padding(.horizontal, -Metrics.margin)
        .scrollClipDisabled()
    }

    private var items: some View {
        ForEach(media) { item in
            PictureStripItem(media: item, height: height, labels: labels, controller: controller) { open(item, $0) }
        }
    }
}

private struct PictureStripItem: View {
    let media: ReplyMedia
    let height: CGFloat
    let labels: Bool
    let controller: SessionController
    let open: (URL) -> Void
    @State private var found: CGFloat?

    var body: some View {
        let aspect = media.aspect.map { CGFloat($0) } ?? found ?? 1
        // A very long or tall one is cropped here and whole in the viewer.
        let width = min(max(height * aspect, height * 0.46), min(height * 1.6, 310))
        VStack(alignment: .leading, spacing: 8) {
            Tile(media: media, side: height * 4, controller: controller, found: $found, open: open)
                .frame(width: width, height: height)
            if labels { Caption(media: media).frame(width: width, alignment: .leading) }
        }
    }
}

private struct Caption: View {
    let media: ReplyMedia

    var body: some View {
        if media.name != nil || !media.caption.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                if let name = media.name { Text(name).font(.klein(.subheadline)).foregroundStyle(Theme.label) }
                if !media.caption.isEmpty { Text(media.caption).font(.klein(.footnote)).foregroundStyle(Theme.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            // The picture itself says it.
            .accessibilityHidden(true)
        }
    }
}

/// The picture, or what stands in for it: while it loads, when it can't be
/// had, and for a video too large to fetch unasked.
private struct Tile: View {
    @Environment(\.openURL) private var openURL
    let media: ReplyMedia
    /// Longest side in pixels.
    let side: CGFloat
    let controller: SessionController
    @Binding var found: CGFloat?
    let open: (URL) -> Void

    private enum Standing: Equatable {
        case waiting, loading, ready(URL), failed
    }

    @State private var standing = Standing.waiting
    @State private var image: UIImage?
    @State private var attempt = 0

    /// Past this it is fetched when asked for.
    private static let unasked = (image: 25_000_000, video: 12_000_000)

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.inner, style: .continuous)
        Button(action: act) {
            Color.clear
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill().transition(.opacity)
                    } else {
                        Theme.quieter
                    }
                }
                .animation(.easeOut(duration: 0.2), value: image == nil)
                .overlay { mark }
                .clipShape(shape)
                // A white page on a white screen still ends somewhere.
                .overlay { shape.strokeBorder(Theme.separator.opacity(0.5), lineWidth: 0.5) }
                .contentShape(shape)
        }
        .buttonStyle(.kleinContent)
        .contextMenu { menu }
        .accessibilityLabel([media.name ?? (media.kind == .video ? "Video" : "Image"), media.caption].filter { !$0.isEmpty }.joined(separator: ". "))
        .accessibilityValue(standing == .failed ? "Not available" : "")
        .accessibilityHint(standing == .failed ? "Tries again" : media.kind == .video ? "Plays it" : "Opens it")
        .accessibilityAddTraits(media.kind == .image ? .isImage : [])
        .accessibilityIdentifier("media")
        .onAppear { if image == nil { show(MediaFiles.shared.picture(media, side: side)) } }
        .task(id: Trigger(attempt: attempt, online: isOnline)) { await load(asked: attempt > 0) }
    }

    private struct Trigger: Equatable { let attempt: Int; let online: Bool }

    private var isOnline: Bool { controller.connectionStatus == .connected }
    private var isWebVideo: Bool { if media.kind == .video, case .web = media.location { true } else { false } }

    @ViewBuilder
    private var mark: some View {
        switch standing {
        case .loading:
            ProgressView().controlSize(side > 1000 ? .regular : .small)
        case .failed:
            VStack(spacing: 6) {
                Image(systemName: media.kind == .video ? "video.slash" : "photo").font(.klein(.title3))
                if side > 1000 { Text("Not available").font(.klein(.footnote)) }
            }
            .foregroundStyle(Theme.secondary)
        case .waiting, .ready:
            if media.kind == .video {
                VStack(spacing: 10) {
                    Image(systemName: isWebVideo ? "safari" : "play.fill")
                        .font(.klein(.title3))
                        .foregroundStyle(Theme.label)
                        .frame(width: 56, height: 56)
                        .glass(Circle())
                    if standing == .waiting, let bytes = media.bytes {
                        Text(Int64(bytes), format: .byteCount(style: .file)).font(.klein(.footnote)).foregroundStyle(Theme.secondary)
                    }
                }
            } else if standing == .waiting, tooLarge, let bytes = media.bytes {
                VStack(spacing: 6) {
                    Image(systemName: "arrow.down.circle").font(.klein(.title2))
                    Text(Int64(bytes), format: .byteCount(style: .file)).font(.klein(.footnote))
                }
                .foregroundStyle(Theme.secondary)
            }
        }
    }

    @ViewBuilder
    private var menu: some View {
        if case .ready(let file) = standing {
            if let image, media.kind == .image {
                Button("Copy", systemImage: "square.on.square") {
                    UIPasteboard.general.image = UIImage(contentsOfFile: file.path) ?? image
                }
            }
            ShareLink(item: file)
        }
        if case .web(let url) = media.location {
            Button("Open in Browser", systemImage: "safari") { openURL(url) }
        }
    }

    private var tooLarge: Bool { (media.bytes ?? 0) > (media.kind == .video ? Self.unasked.video : Self.unasked.image) }

    private func act() {
        switch standing {
        case .ready(let file): open(file)
        case .loading: break
        case .waiting, .failed:
            // The phone's browser plays what an address leads to, page or file.
            if isWebVideo, case .web(let url) = media.location { openURL(url) } else { attempt += 1 }
        }
    }

    private func show(_ picture: UIImage?) {
        guard let picture else { return }
        image = picture
        if picture.size.height > 0 { found = picture.size.width / picture.size.height }
    }

    private func load(asked: Bool) async {
        if case .ready = standing, image != nil { return }
        let files = MediaFiles.shared
        if files.file(media) == nil {
            guard !isWebVideo, asked || !tooLarge else { return }
            // Comes back by itself once the computer does.
            guard isOnline || media.location != .computer else { return }
            standing = .loading
        }
        do {
            let file = try await files.load(media, from: controller)
            let picture = await files.picture(media, side: side, from: file)
            guard !Task.isCancelled else { return standing = .waiting }
            // A picture the phone can't read is no picture; a video may still
            // open where its first frame doesn't draw.
            guard picture != nil || media.kind == .video else { return standing = .failed }
            // It takes its height at once, or the feed loses its end; only
            // the picture itself fades in.
            show(picture)
            standing = .ready(file)
            if asked && media.kind == .video { open(file) }
        } catch {
            standing = Task.isCancelled ? .waiting : .failed
        }
    }
}
