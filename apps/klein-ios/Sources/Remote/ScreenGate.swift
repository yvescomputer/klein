import LocalAuthentication
import SwiftUI
import UIKit

/// Face ID or the passcode before a computer's screen opens: an unlocked phone
/// in someone else's hand shouldn't also be an unlocked Mac.
@MainActor
enum ScreenGate {
    private static let settingKey = "screen-asks-first"
    private static var recent = GatePass()

    static var asks: Bool {
        get { UserDefaults.standard.object(forKey: settingKey) == nil || UserDefaults.standard.bool(forKey: settingKey) }
        set { UserDefaults.standard.set(newValue, forKey: settingKey) }
    }

    /// What this device calls it, for the setting.
    static var method: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        switch context.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        default: return "Passcode"
        }
    }

    static func pass(for name: String) async -> Bool {
        // Gone and back again within a moment is the same person.
        if !asks || recent.holds() { return true }
        let passed = await ask("Control \(name) from this phone.")
        if passed { recent.renew() }
        return passed
    }

    /// A screen that was open left the display: only a moment longer.
    static func left() { recent.renew() }

    /// Asks now, whatever was answered before.
    static func ask(_ reason: String) async -> Bool {
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            // Without a passcode there is nothing to ask for.
            return problem?.code == LAError.passcodeNotSet.rawValue
        }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true
    }
}

/// The app stays upright on a phone, except while a computer's screen is open.
final class OrientationGate: NSObject, UIApplicationDelegate {
    @MainActor static var turns = false {
        didSet {
            guard turns != oldValue else { return }
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                for window in scene.windows {
                    var controller = window.rootViewController
                    while let current = controller {
                        current.setNeedsUpdateOfSupportedInterfaceOrientations()
                        controller = current.presentedViewController
                    }
                }
                if !turns, UIDevice.current.userInterfaceIdiom == .phone {
                    scene.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait))
                }
            }
        }
    }

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        if UIDevice.current.userInterfaceIdiom == .pad { return .all }
        return Self.turns ? .allButUpsideDown : .portrait
    }
}
