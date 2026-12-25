import Foundation

/// How the computer looks (`appearance.get`): the desktop app's colour
/// themes and the one in use, light or dark, and its pets and the one on its
/// composer. `klein serve` and older servers have none.
struct AppearanceInfo: Codable, Equatable {
    struct Palette: Codable, Equatable {
        let background: String
        let foreground: String
        var accent: String?
        var sidebar: String?
        var muted: String?
        var popover: String?
        var red: String?
        var green: String?
        var blue: String?
    }

    struct ThemeInfo: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        var light: Palette?
        var dark: Palette?
    }

    struct PetInfo: Codable, Equatable, Identifiable {
        let id: String
        let name: String
        let description: String
        let version: Int
        /// Changes whenever the sheet does.
        let updatedAt: Double
    }

    let themes: [ThemeInfo]
    /// The theme in use; "" with none.
    let theme: String
    /// "system", "light" or "dark".
    let mode: String
    let pets: [PetInfo]
    /// The pet in use; "" for none.
    let pet: String
}
