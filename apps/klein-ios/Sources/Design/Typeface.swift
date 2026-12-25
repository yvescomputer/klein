import SwiftUI
import UIKit

/// Outremer, Klein's own typeface (`apps/klein/font`), at the sizes of the
/// system's text styles. It grows with Dynamic Type as they do, and what it
/// has no letters for comes from the system's font.
enum Typeface {
    static let text = "Outremer"
    static let code = "Outremer Mono"

    static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: return 34
        case .title: return 28
        case .title2: return 22
        case .title3: return 20
        case .callout: return 16
        case .subheadline: return 15
        case .footnote: return 13
        case .caption: return 12
        case .caption2: return 11
        default: return 17
        }
    }

    /// The words UIKit draws by itself: bar titles, bar buttons and search
    /// fields. Menus, alerts and the share sheet stay the system's.
    static func dressBars() {
        let bar = UINavigationBar.appearance()
        bar.titleTextAttributes = [.font: UIFont.klein(.headline, weight: .semibold)]
        bar.largeTitleTextAttributes = [.font: UIFont.klein(.largeTitle, weight: .bold)]
        for state in [UIControl.State.normal, .highlighted, .disabled] {
            UIBarButtonItem.appearance().setTitleTextAttributes([.font: UIFont.klein(.body, weight: .medium)], for: state)
        }
        UISearchTextField.appearance().font = .klein(.body)
    }

    /// Gives a page the two fonts, under the names the computer's pages use.
    /// A page can't load anything by itself, so they come as data.
    static let pageScript: String = {
        let faces = [("Geist Klein", "Outremer"), ("Geist Mono Klein", "OutremerMono")].compactMap { name, file -> String? in
            guard let url = Bundle.main.url(forResource: file, withExtension: "ttf"), let data = try? Data(contentsOf: url) else { return nil }
            return "[\"\(name)\", \"\(data.base64EncodedString())\"]"
        }
        return """
        for (const [name, data] of [\(faces.joined(separator: ", "))]) {
          const face = new FontFace(name, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { weight: "100 900" });
          document.fonts.add(face);
          face.load();
        }
        """
    }()
}

extension Font {
    /// Text. A headline is semibold, as the system's is.
    static func klein(_ style: TextStyle) -> Font {
        let font = Font.custom(Typeface.text, size: Typeface.size(style), relativeTo: style)
        return style == .headline ? font.weight(.semibold) : font
    }

    /// Text that has its own size and doesn't grow.
    static func klein(fixed size: CGFloat) -> Font { .custom(Typeface.text, fixedSize: size) }

    /// Code and commands.
    static func kleinCode(_ style: TextStyle) -> Font {
        .custom(Typeface.code, size: Typeface.size(style), relativeTo: style)
    }

    static func kleinCode(fixed size: CGFloat) -> Font { .custom(Typeface.code, fixedSize: size) }
}

extension UIFont {
    static func klein(fixed size: CGFloat, weight: Weight = .regular) -> UIFont {
        UIFont(descriptor: UIFontDescriptor(fontAttributes: [
            .family: Typeface.text, .traits: [UIFontDescriptor.TraitKey.weight: weight],
        ]), size: size)
    }

    /// Grows with Dynamic Type in a view that adjusts for it.
    static func klein(_ style: TextStyle, weight: Weight = .regular) -> UIFont {
        let size: CGFloat = style == .largeTitle ? 34 : 17
        return UIFontMetrics(forTextStyle: style).scaledFont(for: .klein(fixed: size, weight: weight))
    }
}
