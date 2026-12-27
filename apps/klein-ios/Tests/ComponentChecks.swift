import Foundation

/// Portable checks for visual tokens, shared composer choices and source membership.
/// Run with Tests/check-components.sh from macOS or Linux.
@main
private enum ComponentChecks {
    static func main() throws {
        let sizes = Metrics.ButtonSize.allCases
        for size in sizes {
            precondition(size.target >= 44, "\(size) needs a larger tap target")
            precondition(size.target >= size.height)
        }

        for fill in [Metrics.fill.light, Metrics.fill.dark] {
            let contrast = whiteContrast(fill)
            precondition(contrast >= 4.5, "Send and its primary actions need readable labels")
            print(String(format: "Primary #%06X contrast %.2f to 1", fill, contrast))
        }

        try checkModeChanges()
        checkIssueDraft()
        checkTables()
        checkSyntax()
        try checkReplyMedia()
        checkFileLinks()
        checkDiffs()
        RemoteChecks.run()
        let paths = Array(CommandLine.arguments.dropFirst())
        try checkSources(paths)
        print("Checked \(sizes.count) button sizes, permission changes, tables, reply media, file links, diffs, the issue draft and \(paths.count) app sources.")
    }

    /// `precondition` can't take a throwing expression.
    private static func check(_ holds: Bool, _ message: String = "Reply media") { precondition(holds, message) }

    private static func checkDiffs() {
        func read(_ diff: String) -> [String] {
            DiffLine.parse(diff).map { line in
                let mark = switch line.kind { case .same: " "; case .added: "+"; case .removed: "-"; case .gap: "~" }
                return "\(mark)\(line.number.map(String.init) ?? "")|\(line.text)"
            }
        }
        // Numbers of the new file, and of the old one where a line is gone. The lengths in the heading are wrong.
        check(read("--- a/x.swift\n+++ b/x.swift\n@@ -18,99 +20,1 @@ class X {\n a\n-b\n+c\n+d\n e\n@@ -30,2 +33,2 @@\n--- f\n+g\n\\ No newline at end of file\n")
            == ["~|class X {", " 20|a", "-19|b", "+21|c", "+22|d", " 23|e", "~|9 unchanged lines", "-30|-- f", "+33|g"], "Numbers")
        check(read("@@ -1,2 +1,2 @@\n-a\n+b\n\n c") == ["-1|a", "+1|b", " 2|", " 3|c"], "From the top, with a bare empty line")
        // Two edits of one file, the second further up.
        check(read("@@ -9 +9 @@\n+a\n@@ -2 +2 @@\n+b") == ["~|8 unchanged lines", "+9|a", "~|", "+2|b"], "Two edits")
        // Codex says at most what an edit is inside of.
        check(read("@@ func a()\n-b\n+c") == ["~|func a()", "-|b", "+|c"] && read("@@\n+c") == ["+|c"], "Without places")
        check(read("+a\n+\n+b\n") == ["+1|a", "+2|", "+3|b"] && read("-a") == ["-1|a"], "A whole file")
        check(read("diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y").isEmpty && read("").isEmpty, "Only a new name")
        check(read("plain\n words") == [" |plain", " | words"], "Not a diff")

        check("/work/app/src/a.ts".path(in: "/work/app") == "src/a.ts" && "/work/app/a.ts".path(in: "/work/app/") == "a.ts", "Inside the project")
        check("/work/app".path(in: "/work/app") == "" && "/work/apple/a".path(in: "/work/app") == "/work/apple/a" && "a.ts".path(in: nil) == "a.ts", "Outside it")
    }

    /// A name is no keyword or number, whatever it is spelled like.
    private static func checkSyntax() {
        func read(_ code: String, _ language: String) -> [String] { SyntaxTokens.tokenize(code, language: language).map { "\($0.kind) \(code[$0.range])" } }
        check(read("for x in a.map { $0 + 1 }", "swift") == ["keyword for", "keyword in", "number 1"], "$0")
        check(read("find(of: a, for: b)\ncase .default: nil\ndefault: 2", "swift") == ["keyword case", "keyword nil", "keyword default", "number 2"], "Labels and members")
    }

    private static func checkTables() {
        let source = #"""
        | Item | Status | Cost |
        | :--- | :---: | ---: |
        | A\|B | `a|b` | 12 | ignored |
        | C | pending |
        """#
        let table = MarkdownBlock.table(
            header: ["Item", "Status", "Cost"],
            alignments: [.leading, .center, .trailing],
            rows: [["A|B", "`a|b`", "12"], ["C", "pending"]]
        )
        precondition(Markdown.parse(source) == [table])
        precondition(Markdown.parseCached(source, cacheResult: false) == [table])
        let quote = source.split(separator: "\n").map { "> " + $0 }.joined(separator: "\n")
        precondition(Markdown.parse(quote) == [.quote([table])])
        for invalid in ["A | B\n-- | -- | --", "A | B\n--:-- | --"] {
            if case .table = Markdown.parse(invalid).first { preconditionFailure("Invalid table") }
        }
    }

    private static func checkReplyMedia() throws {
        let id = "d489ff0c-e11c-456d-a57d-fcd510461211"
        func media(_ list: String) throws -> [ReplyMedia]? {
            let json = #"{"turnId":"t","text":"Done","stopReason":"completed","media":\#(list)}"#
            return try JSONDecoder().decode(TurnResult.self, from: Data(json.utf8)).media?.items
        }
        func entry(_ kind: String, _ source: String, id: String = id, more: String = "") -> String {
            #"{"id":"\#(id)","kind":"\#(kind)","source":"\#(source)","title":"Demo","caption":"A clip"\#(more)}"#
        }
        func location(_ kind: String, _ source: String, id: String = id) throws -> ReplyMedia.Location? {
            try media("[\(entry(kind, source, id: id))]")?.first?.location
        }
        try check(location("video", "klein-media://files/\(id)") == .computer)
        try check(location("page", "klein-viz://v/\(id)") == .computer)
        try check(location("video", "https://example.org/a.mp4") == .web(URL(string: "https://example.org/a.mp4")!))
        for (kind, source, id) in [
            ("image", "file:///private/test", id), ("image", "https://user:password@example.org/", id), ("image", "klein-media://files/other", id),
            ("page", "https://example.org/", id), ("image", "klein-viz://v/\(id)", id), ("image", "klein-media://files/../../x", "../../x"),
        ] {
            try check(location(kind, source, id: id) == nil, "\(source) mustn't be shown")
        }
        let good = entry("image", "klein-media://files/\(id)", more: #","seen":true,"width":1206,"height":2622,"bytes":5"#)
        // Something newer beside it, or something broken, leaves the rest.
        let mixed = try media(#"[{"id":"1","kind":"hologram"},7,\#(good)]"#)
        precondition(mixed?.count == 1 && mixed?[0].seen == true && mixed?[0].aspect == 1206.0 / 2622.0)
        try check(media(#""not a list""#) == [])
        let plain = Data(#"{"turnId":"t","text":"Hi","stopReason":"completed"}"#.utf8)
        try check(JSONDecoder().decode(TurnResult.self, from: plain).media == nil)
    }

    private static func whiteContrast(_ rgb: UInt32) -> Double {
        func linear(_ byte: UInt32) -> Double {
            let v = Double(byte & 255) / 255
            return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
        }
        let light = 0.2126 * linear(rgb >> 16) + 0.7152 * linear(rgb >> 8) + 0.0722 * linear(rgb)
        return 1.05 / (light + 0.05)
    }

    /// The same cases as `klein-kit/packages/server/test/linked-files.test.ts`: both
    /// ends must read a link alike.
    private static func checkFileLinks() {
        for (link, path, line, page) in [
            ("./review.html", "./review.html", nil, nil), ("review.html#finding-2", "review.html", nil, nil),
            ("slides.pdf#page=14", "slides.pdf", nil, 14), ("slides.pdf:14", "slides.pdf", nil, 14),
            ("src/a.ts:42:7", "src/a.ts", 42, nil), ("src/a.ts:10-20", "src/a.ts", 10, nil), ("src/a.ts#L42", "src/a.ts", 42, nil),
            ("/a/My%20Report.pdf", "/a/My Report.pdf", nil, nil), ("/a/My Report.pdf", "/a/My Report.pdf", nil, nil),
            ("file:///a/b.md", "/a/b.md", nil, nil), ("file://localhost/a/b.md", "/a/b.md", nil, nil),
            ("100%.md", "100%.md", nil, nil), ("~/x.md", "~/x.md", nil, nil),
        ] as [(String, String, Int?, Int?)] {
            let file = FileLink(link)
            precondition(file?.path == path && file?.line == line && file?.page == page, "File link \(link)")
            precondition(file?.url.flatMap { FileLink(url: $0) } == file, "File link \(link) through a tap")
        }
        for link in ["https://example.org/a.pdf", "mailto:a@example.org", "javascript:alert(1)", "//host/share/a.md", "file://host/a.md", "#top", ""] {
            precondition(FileLink(link) == nil, "No file: \(link)")
        }
        precondition(FileLink(code: "out/report.html")?.kind == .page && FileLink(code: "slides.pdf#page=3")?.page == 3)
        for code in ["README.md", "open report.html", "https://example.org/a.html"] { precondition(FileLink(code: code) == nil, "No file: \(code)") }
        precondition(FileLink.plain("A \u{E200}visualize\u{E202}{\"path\":\"/x/a b.html\",\"title\":\"Flow\"}\u{E201}.") == "A [Flow](</x/a b.html>).")
        precondition(FileLink.plain(#"See :codex-file-citation{path="/x/a.ts" line=3} :codex-annotation{id=1}."#) == "See [a.ts](</x/a.ts>).")
        precondition(FileLink.plain("Schön") == "Schön")
    }

    private static func checkModeChanges() throws {
        let ids = ComposerOptions.modes.map(\.id)
        let all = Set(ids)
        precondition(ids == ["accept-edits", "full-auto"])
        precondition(ComposerOptions.modes.map(\.label) == ["Auto", "Full access"])
        precondition(ComposerOptions.allowedModes(["ask", "read-only"]).isEmpty)
        precondition(ComposerOptions.allowedModes(["ask", "accept-edits"]).map(\.id) == ["accept-edits"])
        precondition(ComposerOptions.clampedMode("ask", allowed: nil) == "accept-edits")
        precondition(ComposerOptions.clampedMode("full-auto", allowed: ["accept-edits"]) == "accept-edits")
        precondition(ComposerOptions.clampedMode("accept-edits", allowed: ["ask", "full-auto"]) == "ask")
        for id in ids {
            let last = ComposerOptions.permissionPatch(for: id, isOn: false, enabled: [id])
            precondition(last == nil, "At least one mode must remain available")
            let remove = ComposerOptions.permissionPatch(for: id, isOn: false, enabled: all)
            guard case .value(let allowed)? = remove?.permissionModes else {
                preconditionFailure("Removing one mode must send a restricted list")
            }
            precondition(allowed == ids.filter { $0 != id })
            let restored = ComposerOptions.permissionPatch(for: id, isOn: true, enabled: Set(allowed))
            let json = try JSONEncoder().encode(restored)
            precondition(String(decoding: json, as: UTF8.self) == #"{"permissionModes":null}"#,
                         "Restoring every mode must explicitly clear the restriction")
        }
        precondition(ComposerOptions.clampedMode("full-auto", allowed: ["read-only", "ask"]) == "ask")
    }

    private static func checkIssueDraft() {
        func body(_ version: String?) -> String {
            guard let url = IssueReport.draftURL(version: version),
                  var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  let items = parts.queryItems else {
                preconditionFailure("Missing GitHub draft")
            }
            parts.query = nil
            precondition(parts.string == "https://github.com/yvescomputer/klein/issues/new")
            precondition(items.map(\.name).sorted() == ["body", "title"])
            precondition(items.first { $0.name == "title" }?.value == "[iOS] ")
            return items.first { $0.name == "body" }?.value ?? ""
        }

        let expected = [
            "<!-- Use invented examples. Keep private data, logs and credentials out of reports. "
                + "Email hello@yves.computer for security or privacy concerns. -->",
            "", "### Klein version and platform", "", "0.1.0 on iOS",
            "", "### Where did it happen?", "", "",
            "### Steps to reproduce", "", "1. ", "",
            "### What did you expect?", "", "",
            "### What happened instead?", "",
        ].joined(separator: "\n")
        precondition(body("0.1.0") == expected)
        precondition(body("12.34.56") == expected.replacingOccurrences(of: "0.1.0", with: "12.34.56"))
        let invalid: [String?] = [nil, "", "1.2.3\nprivate", "1.2&labels=bug", String(repeating: "9", count: 100)]
        for value in invalid {
            precondition(body(value) == expected.replacingOccurrences(of: "0.1.0", with: "Unknown version"))
        }
    }

    private static func checkSources(_ paths: [String]) throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: "Klein.xcodeproj/project.pbxproj"))
        let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
        guard let root = plist as? [String: Any],
              let objects = root["objects"] as? [String: [String: Any]],
              let target = objects.values.first(where: {
                  $0["isa"] as? String == "PBXNativeTarget" && $0["name"] as? String == "Klein"
              }),
              let phases = target["buildPhases"] as? [String],
              let sources = phases.compactMap({ objects[$0] }).first(where: {
                  $0["isa"] as? String == "PBXSourcesBuildPhase"
              }),
              let files = sources["files"] as? [String] else {
            preconditionFailure("Missing Klein source build phase")
        }
        let included = files.compactMap { buildID -> String? in
            guard let ref = objects[buildID]?["fileRef"] as? String else { return nil }
            return objects[ref]?["path"] as? String
        }
        let expected = paths.map { URL(fileURLWithPath: $0).lastPathComponent }
        precondition(included.sorted() == expected.sorted(), "Register each source exactly once in Klein.xcodeproj")

        let styles = try NSRegularExpression(pattern: #"\.buttonStyle\s*\(\s*(?!\s*\.klein)"#)
        let fonts = try NSRegularExpression(pattern: #"\.font\(\s*(?!\s*(\.klein|font\)))|systemFont\(|preferredFont\("#)
        for path in paths {
            guard !path.hasPrefix("Sources/Design/") else { continue }
            let source = try String(contentsOfFile: path, encoding: .utf8)
            let range = NSRange(source.startIndex..., in: source)
            precondition(styles.firstMatch(in: source, range: range) == nil,
                         "\(path) should use a Klein style or leave the native control unstyled")
            precondition(!source.contains(": ButtonStyle {"), "\(path) defines a style outside Design")
            precondition(fonts.firstMatch(in: source, range: range) == nil,
                         "\(path) should set text in Outremer: .klein(...) or .kleinCode(...)")
        }
    }
}
