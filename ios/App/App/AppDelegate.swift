import UIKit
import Capacitor
import CapApp_SPM
import FirebaseMessagingPlugin

// Adopted by App.swift through @UIApplicationDelegateAdaptor. App.swift owns the
// entry point and the window; this class keeps the app-level callbacks.
class AppDelegate: NSObject, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        if NativeLogStore.shared.didPreviousSessionEndAbnormally() {
            NativeLogStore.shared.write("[WARN] native.previous_session_may_have_crashed")
        }
        NativeLogStore.shared.write("[INFO] native.app_launched")
        return true
    }

    // Names SceneDelegate as the scene delegate class; Info.plist no longer does.
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    // Under SwiftUI, UIKit no longer asks CAPBridgeViewController for supported
    // orientations, so forward to Capacitor.
    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }

    // Forward APNs registration results to @capacitor-firebase/messaging.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    // Since @capacitor-firebase/messaging 9 the plugin receives silent pushes through
    // this call and invokes completionHandler itself.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable : Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        FirebaseMessagingPlugin.handleRemoteNotificationReceived(userInfo, completionHandler: completionHandler)
    }
}
