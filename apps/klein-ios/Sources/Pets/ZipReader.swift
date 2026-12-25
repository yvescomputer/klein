import Compression
import Foundation

/// Reads the files out of a zip, as codex-pets.net hands pets out: stored
/// or deflated entries, no encryption, no zip64. Enough for a pet's folder;
/// not a general archiver.
enum ZipReader {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// Every file entry, by its path in the archive. Folders are left out;
    /// an entry larger than `limit` once inflated is refused.
    static func entries(of data: Data, limit: Int = 24 * 1024 * 1024) throws -> [String: Data] {
        let bytes = [UInt8](data)
        guard let end = endOfCentralDirectory(bytes) else { throw Failure("That isn't a zip file.") }
        let count = Int(u16(bytes, end + 10))
        var at = Int(u32(bytes, end + 16))
        var files: [String: Data] = [:]
        for _ in 0..<count {
            guard at + 46 <= bytes.count, u32(bytes, at) == 0x0201_4B50 else { throw Failure("The zip's directory is damaged.") }
            let flags = u16(bytes, at + 8)
            let method = u16(bytes, at + 10)
            let compressed = Int(u32(bytes, at + 20))
            let size = Int(u32(bytes, at + 24))
            let nameLength = Int(u16(bytes, at + 28))
            let extraLength = Int(u16(bytes, at + 30))
            let commentLength = Int(u16(bytes, at + 32))
            let local = Int(u32(bytes, at + 42))
            guard at + 46 + nameLength <= bytes.count else { throw Failure("The zip's directory is damaged.") }
            let name = String(decoding: bytes[(at + 46)..<(at + 46 + nameLength)], as: UTF8.self)
            at += 46 + nameLength + extraLength + commentLength

            if name.hasSuffix("/") || name.hasPrefix("__MACOSX/") { continue }
            guard flags & 1 == 0 else { throw Failure("The zip is encrypted.") }
            guard size <= limit else { throw Failure("\(name) is too big.") }
            guard local + 30 <= bytes.count, u32(bytes, local) == 0x0403_4B50 else { throw Failure("The zip is damaged.") }
            let start = local + 30 + Int(u16(bytes, local + 26)) + Int(u16(bytes, local + 28))
            guard start + compressed <= bytes.count else { throw Failure("The zip is cut short.") }
            let body = Array(bytes[start..<(start + compressed)])
            switch method {
            case 0:
                files[name] = Data(body)
            case 8:
                files[name] = try inflate(body, size: size)
            default:
                throw Failure("\(name) is packed in a way Klein can't read.")
            }
        }
        return files
    }

    private static func endOfCentralDirectory(_ bytes: [UInt8]) -> Int? {
        guard bytes.count >= 22 else { return nil }
        // The record is the last thing in the file, before a comment of up to 64 KB.
        let lowest = max(0, bytes.count - 22 - 65_535)
        var at = bytes.count - 22
        while at >= lowest {
            if u32(bytes, at) == 0x0605_4B50 { return at }
            at -= 1
        }
        return nil
    }

    /// Raw DEFLATE, which is what Apple's `COMPRESSION_ZLIB` decodes.
    private static func inflate(_ input: [UInt8], size: Int) throws -> Data {
        guard size > 0 else { return Data() }
        var output = [UInt8](repeating: 0, count: size)
        let written = input.withUnsafeBufferPointer { source in
            output.withUnsafeMutableBufferPointer { target in
                compression_decode_buffer(
                    target.baseAddress!, size,
                    source.baseAddress!, input.count,
                    nil, COMPRESSION_ZLIB
                )
            }
        }
        guard written == size else { throw Failure("A file in the zip didn't unpack.") }
        return Data(output)
    }

    private static func u16(_ bytes: [UInt8], _ at: Int) -> UInt16 {
        guard at + 1 < bytes.count else { return 0 }
        return UInt16(bytes[at]) | UInt16(bytes[at + 1]) << 8
    }

    private static func u32(_ bytes: [UInt8], _ at: Int) -> UInt32 {
        guard at + 3 < bytes.count else { return 0 }
        return UInt32(bytes[at]) | UInt32(bytes[at + 1]) << 8 | UInt32(bytes[at + 2]) << 16 | UInt32(bytes[at + 3]) << 24
    }
}
