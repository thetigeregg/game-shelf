import UIKit

// Intentionally empty. App.swift owns the window and routes URL opens and
// universal links through its .onOpenURL / .onContinueUserActivity modifiers.
// Implementing scene(_:openURLContexts:) or scene(_:continue:) here would take
// delivery away from those modifiers.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
