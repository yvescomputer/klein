import Foundation

/// The only app data in the GitHub draft is the public release number.
enum IssueReport {
    static let supportEmail = "hello@yves.computer"

    static func draftURL(version: String?) -> URL? {
        let body = """
        <!-- Use invented examples. Keep private data, logs and credentials out of reports. Email \(supportEmail) for security or privacy concerns. -->

        ### Klein version and platform

        \(releaseNumber(version)) on iOS

        ### Where did it happen?


        ### Steps to reproduce

        1.\u{20}

        ### What did you expect?


        ### What happened instead?

        """
        var components = URLComponents(string: "https://github.com/yvescomputer/klein/issues/new")
        components?.queryItems = [
            URLQueryItem(name: "title", value: "[iOS] "),
            URLQueryItem(name: "body", value: body),
        ]
        return components?.url
    }

    private static func releaseNumber(_ raw: String?) -> String {
        guard let raw, raw.utf8.count <= 32,
              raw.range(of: #"\A[0-9]+(?:\.[0-9]+){0,2}\z"#, options: .regularExpression) != nil else {
            return "Unknown version"
        }
        return raw
    }
}
