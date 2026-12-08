import SwiftUI
import Capacitor
import CapApp_SPM

public struct CapacitorView: UIViewControllerRepresentable {
    // MainViewController (a CAPBridgeViewController subclass in CapApp-SPM)
    // registers the app's local plugins, so use it instead of the template's
    // plain CAPBridgeViewController.
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
