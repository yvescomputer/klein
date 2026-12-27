import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Attachments staged in a composer. Photos and files picked on the phone are
/// uploaded to the server immediately (the wire `upload` op) so sending only
/// references server paths; server-side paths can also be added directly.
@MainActor
@Observable
final class AttachmentBasket {
    struct Item: Identifiable {
        enum State {
            case uploading
            case uploaded(path: String)
            case failed(String)
        }

        /// Where a phone-side attachment comes from, to upload it again.
        enum Source {
            case photo(PhotosPickerItem)
            case file(URL)
        }

        let id = UUID()
        let name: String
        var source: Source?
        var state: State

        var uploadStatus: String {
            switch state {
            case .uploading: return "Uploading"
            case .uploaded: return "Attached"
            case .failed: return "Upload failed"
            }
        }

        var failure: String? {
            if case .failed(let reason) = state { return reason }
            return nil
        }
    }

    private(set) var items: [Item] = []
    /// The server's upload cap, checked before a file is read at all.
    private var limit: @MainActor () -> Int
    private var uploader: (String, Data) async throws -> String

    init(limit: @escaping @MainActor () -> Int, uploader: @escaping (String, Data) async throws -> String) {
        self.limit = limit
        self.uploader = uploader
    }

    /// The message goes to another computer after all: what came from this
    /// phone is uploaded there, and a file on the old computer can't come along.
    func move(from old: String, limit: @escaping @MainActor () -> Int, uploader: @escaping (String, Data) async throws -> String) {
        self.limit = limit
        self.uploader = uploader
        // New items, so an upload still on its way to the old computer finds none.
        items = items.map { item in
            Item(name: item.name, source: item.source, state: item.source == nil ? .failed("is only on \(old)") : .uploading)
        }
        for item in items { upload(item) }
    }

    var uploading: Bool {
        items.contains { if case .uploading = $0.state { return true } else { return false } }
    }

    var readyPaths: [String] {
        items.compactMap { if case .uploaded(let path) = $0.state { return path } else { return nil } }
    }

    var isEmpty: Bool { items.isEmpty }

    var failedCount: Int { items.filter { $0.failure != nil }.count }

    static func dropTitle(_ failed: Int) -> String {
        failed == 1
            ? "1 attachment didn’t upload and won’t be sent"
            : "\(failed) attachments didn’t upload and won’t be sent"
    }

    func clear() {
        items.removeAll()
    }

    func remove(_ id: UUID) {
        items.removeAll { $0.id == id }
    }

    func addServerPath(_ path: String) {
        let trimmed = path.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return }
        items.append(Item(name: (trimmed as NSString).lastPathComponent, state: .uploaded(path: trimmed)))
    }

    /// Named as the bubble and the thread title show them; the server keeps
    /// same-named uploads apart.
    func addPhotos(_ selections: [PhotosPickerItem]) {
        for (index, selection) in selections.enumerated() {
            let name = selections.count == 1 ? "Photo.jpg" : "Photo \(index + 1).jpg"
            let item = Item(name: name, source: .photo(selection), state: .uploading)
            items.append(item)
            upload(item)
        }
    }

    func addFiles(_ urls: [URL]) {
        for url in urls {
            let item = Item(name: url.lastPathComponent, source: .file(url), state: .uploading)
            items.append(item)
            upload(item)
        }
    }

    func recordPickerFailure(_ error: Error) {
        items.append(Item(name: "File", source: nil, state: .failed(Self.reason(error))))
    }

    /// Uploads a failed attachment again: the photo may be downloaded from
    /// iCloud by now, or the connection back.
    func retry(_ id: UUID) {
        guard let index = items.firstIndex(where: { $0.id == id }),
              items[index].failure != nil, items[index].source != nil
        else { return }
        items[index].state = .uploading
        upload(items[index])
    }

    private func upload(_ item: Item) {
        guard let source = item.source else { return }
        let limit = self.limit(), uploader = self.uploader
        Task {
            do {
                let data: Data
                switch source {
                case .photo(let selection):
                    guard let raw = try await selection.loadTransferable(type: Data.self) else {
                        throw UploadError.unreadable
                    }
                    data = await Task.detached(priority: .userInitiated) {
                        AttachmentBasket.normalizedJPEG(raw)
                    }.value
                    guard data.count <= limit else { throw UploadError.tooLarge(limit) }
                case .file(let url):
                    data = try await Task.detached(priority: .userInitiated) {
                        try AttachmentBasket.read(url, limit: limit)
                    }.value
                }
                let path = try await uploader(item.name, data)
                self.update(item.id, to: .uploaded(path: path))
            } catch {
                self.update(item.id, to: .failed(Self.reason(error)))
            }
        }
    }

    /// Off the main actor, and sized before it's read: a 60 MB video fails
    /// here, not by closing the socket every thread shares.
    nonisolated private static func read(_ url: URL, limit: Int) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > limit {
            throw UploadError.tooLarge(limit)
        }
        let data = try Data(contentsOf: url)
        guard data.count <= limit else { throw UploadError.tooLarge(limit) }
        return data
    }

    nonisolated private static func reason(_ error: Error) -> String {
        if let described = (error as? LocalizedError)?.errorDescription { return described }
        return "Couldn’t upload it."
    }

    private func update(_ id: UUID, to state: Item.State) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        items[index].state = state
    }

    /// Re-encodes picked photos as capped JPEG via ImageIO thumbnailing: HEIC
    /// becomes universally readable and multi-megabyte originals are downsampled
    /// directly during decode without allocating a full-size bitmap.
    nonisolated private static func normalizedJPEG(_ data: Data) -> Data {
        let maxDimension = 2800
        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) {
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            let pixelWidth = props?[kCGImagePropertyPixelWidth] as? Int ?? maxDimension
            let pixelHeight = props?[kCGImagePropertyPixelHeight] as? Int ?? maxDimension
            let targetMax = max(1, min(maxDimension, max(pixelWidth, pixelHeight)))
            let thumbOptions: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: targetMax,
            ]
            if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) {
                let output = NSMutableData()
                if let destination = CGImageDestinationCreateWithData(
                    output as CFMutableData,
                    UTType.jpeg.identifier as CFString,
                    1,
                    nil
                ) {
                    let encodeOptions: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.85]
                    CGImageDestinationAddImage(destination, cgImage, encodeOptions as CFDictionary)
                    if CGImageDestinationFinalize(destination) {
                        return output as Data
                    }
                }
                if let jpeg = UIImage(cgImage: cgImage).jpegData(compressionQuality: 0.85) {
                    return jpeg
                }
            }
        }
        guard let image = UIImage(data: data) else { return data }
        let pixelWidth = image.size.width * image.scale
        let pixelHeight = image.size.height * image.scale
        let largest = max(pixelWidth, pixelHeight)
        let scaled: UIImage
        if largest > CGFloat(maxDimension) {
            let factor = CGFloat(maxDimension) / largest
            let size = CGSize(width: (pixelWidth * factor).rounded(), height: (pixelHeight * factor).rounded())
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            scaled = UIGraphicsImageRenderer(size: size, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: size))
            }
        } else {
            scaled = image
        }
        return scaled.jpegData(compressionQuality: 0.85) ?? data
    }
}

/// What goes along with the message, and how each is getting there.
struct AttachmentStrip: View {
    let basket: AttachmentBasket

    var body: some View {
        if !basket.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { ForEach(basket.items) { chip($0) } }
                }
                ForEach(basket.items.filter { $0.failure != nil }) { item in
                    HStack(spacing: 12) {
                        ProblemText(message: item.isElsewhere ? "\(item.name) \(item.failure ?? "")" : "\(item.name): \(item.failure ?? "")")
                        if item.source != nil {
                            Button("Try Again") { basket.retry(item.id) }
                                .buttonStyle(.klein(.plain, size: .small))
                                .accessibilityLabel("Upload \(item.name) again")
                        }
                    }
                }
            }
        }
    }

    private func chip(_ item: AttachmentBasket.Item) -> some View {
        HStack(spacing: 0) {
            HStack(spacing: 8) {
                switch item.state {
                case .uploading: ProgressView().controlSize(.small)
                case .uploaded: Image(systemName: item.isPhoto ? "photo" : "doc").foregroundStyle(Theme.secondary)
                case .failed: Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.red)
                }
                Text(item.name).foregroundStyle(Theme.label).lineLimit(1).truncationMode(.middle).frame(maxWidth: 180)
            }
            .font(.klein(.subheadline))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(item.name)
            .accessibilityValue(item.uploadStatus)
            Button("Remove \(item.name)", systemImage: "xmark") { basket.remove(item.id) }
                .labelStyle(.iconOnly)
                .font(.klein(.footnote))
                .buttonStyle(.kleinContent)
                .foregroundStyle(Theme.secondary)
                .frame(width: 36, height: 38)
        }
        .padding(.leading, 14)
        .background(Theme.quiet, in: Capsule())
    }
}

private extension AttachmentBasket.Item {
    var isPhoto: Bool { if case .photo = source { true } else { false } }
    /// A file of the computer the message was to go to before.
    var isElsewhere: Bool { source == nil && failure?.hasPrefix("is only on") == true }
}

/// Held by the screen, so a picker outlives the composer it was opened from.
struct AttachmentPickerState {
    var photosPresented = false
    var filesPresented = false
    var serverPathPresented = false
}

struct AttachMenu: View {
    let serverName: String
    @Binding var picker: AttachmentPickerState

    var body: some View {
        Menu("Attach", systemImage: "plus") {
            Button("Photos", systemImage: "photo.on.rectangle") { picker.photosPresented = true }
            Button("Files", systemImage: "folder") { picker.filesPresented = true }
            Button("Path on \(serverName)…", systemImage: "desktopcomputer") { picker.serverPathPresented = true }
        }
        .labelStyle(.iconOnly)
        .accessibilityIdentifier("attach")
    }
}

/// Applies the photo picker + file importer sheets for one composer.
struct AttachmentPickers: ViewModifier {
    let basket: AttachmentBasket
    let serverName: String
    @Binding var picker: AttachmentPickerState
    @State private var photoSelection: [PhotosPickerItem] = []
    @State private var path = ""

    func body(content: Content) -> some View {
        content
            .alert("Attach a File From \(serverName)", isPresented: $picker.serverPathPresented) {
                TextField("/path/on/\(serverName)", text: $path)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                Button("Attach") {
                    basket.addServerPath(path)
                    path = ""
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("The path of a file that is already there.")
            }
            .photosPicker(
                isPresented: $picker.photosPresented,
                selection: $photoSelection,
                maxSelectionCount: 4,
                matching: .images
            )
            .onChange(of: photoSelection) {
                guard !photoSelection.isEmpty else { return }
                basket.addPhotos(photoSelection)
                photoSelection = []
            }
            .fileImporter(
                isPresented: $picker.filesPresented,
                allowedContentTypes: [.item],
                allowsMultipleSelection: true
            ) { result in
                switch result {
                case .success(let urls):
                    basket.addFiles(urls)
                case .failure(let error):
                    basket.recordPickerFailure(error)
                }
            }
    }
}
