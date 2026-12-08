# Capacitor 9 upgrade and dependency update plan

This plan covers three repos that share one architecture: **game-shelf**, **go-gather** and
**poke-tcg**. Each is an Angular 22 and Ionic 9 app. Each ships an iOS-only Capacitor shell that
uses Swift Package Manager (SPM), with two app targets (`App DEV` and `App PROD`) and Info.plists
generated from `Info.shared.plist` plus per-target overlays. Each delivers web updates over the air
(OTA) with `@capawesome/capacitor-live-update`, and builds TestFlight releases with fastlane on
GitHub's `xcode-27` runner.

Source: the official "Updating from Capacitor 8 to Capacitor 9" guide, plus a read of the
`@capacitor/cli@9.1.1` migrator source. Versions and findings are from **2026-12-08**. Before you
start in a repo, check the version tables again with `npm view` and update them.

## Summary

Do the work as **one pull request (PR) per repo**, on a `chore/capacitor-9` branch, with ordered
commits:

1. **Phase 0: dependency pass with Capacitor held at 8.x** (`chore(deps): …`). Run the full
   validation suite at this commit, before any Capacitor 9 work starts.
2. **Phase 1: Capacitor 9 upgrade** (`build(ios): upgrade to Capacitor 9`), stacked on top.
3. **Phase 2: follow-up sweep** (`chore(deps): …`), only if anything moves after the upgrade.

Why one PR with ordered commits:

- One native-shell release, so one TestFlight cycle and one round of device testing. Phase 0
  usually moves Capacitor 8 patch versions, so splitting it out would cost its own TestFlight
  release.
- Validating at the Phase 0 commit keeps failures traceable. Anything that breaks there is not
  Capacitor 9, and the commits can be reviewed one at a time.
- `npx cap migrate` runs `npm install` itself. Starting from a lockfile that is already up to date
  keeps its install small and keeps ERESOLVE failures from tangling with the migration.
- The trade-off: a squash merge folds everything into one commit, so a revert undoes the ordinary
  dependency bumps too. Merge without squashing if you want to keep a separate revert.
- The PR changes the native shell, so the release that ships it goes through TestFlight, not OTA.

Recommended rollout: **game-shelf first** (it has the most custom native code, so it surfaces the
most surprises), then **go-gather**, then **poke-tcg**. After each repo, add what you learned to
[Lessons learned](#lessons-learned) so the next repo benefits.

## Prerequisites

| Requirement (Capacitor 9)                                      | State on 2026-12-08                                                                                          | Action                                                                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Node ≥ 24 (`@capacitor/cli` engines `>=24.0.0`)                | `.nvmrc` is `24.22.3` in all three. CI uses `node-version-file: .nvmrc`.                                     | None                                                                                                                                         |
| npm 11 (the guide warns about npm 12 blocking install scripts) | npm 11.19.1. The shared `@thetigeregg/ncu-config` holds `npm` at minor.                                      | Keep the hold. Watch for `install-scripts` warnings from `cap migrate`.                                                                      |
| Xcode 27                                                       | The `ios-testflight.yml` job runs on `xcode-27` with `Xcode_27.2.app`.                                       | Check locally with `xcodebuild -version`.                                                                                                    |
| iOS deployment target 16.0                                     | **15.0** in every build configuration. `CapApp-SPM` has `.iOS(.v15)`.                                        | `cap migrate` and `cap sync` change it. Verify.                                                                                              |
| UIScene lifecycle (8.5)                                        | Done in all three: `SceneDelegate.swift` exists and `configurationForConnecting` is in `AppDelegate`.        | None                                                                                                                                         |
| SPM, not CocoaPods                                             | All three use SPM.                                                                                           | Skip every CocoaPods and Podfile step.                                                                                                       |
| Android                                                        | **No `android/` folder in any repo.**                                                                        | Skip the guide's whole Android section (Gradle, AGP, R8, edge-to-edge, System Bars, `ACCESS_LOCAL_NETWORK`, the Splash Screen fade default). |
| Cordova plugins                                                | None. The `ios/capacitor-cordova-ios-plugins/` leftovers in go-gather and poke-tcg are gitignored and empty. | You can delete them locally. Don't set `forceCordovaInclusion`.                                                                              |
| Custom Run Script phases                                       | None (`shellScript` count is 0 in every `project.pbxproj`).                                                  | `ENABLE_USER_SCRIPT_SANDBOXING = YES` is safe.                                                                                               |
| TestFlight job time limit                                      | `timeout-minutes: 60`                                                                                        | The first Capacitor 9 build compiles Capacitor from source. Watch how long the first run takes.                                              |

## Plugin readiness (npm, 2026-12-08)

| Package                             | Installed (gs / gg / pt) | Latest    | Peer `@capacitor/core` | Notes                                                          |
| ----------------------------------- | ------------------------ | --------- | ---------------------- | -------------------------------------------------------------- |
| `@capacitor/core`, `cli`, `ios`     | 8.6.3 / 8.6.2 / 8.6.2    | 9.1.1     | —                      | `ios` peers `^9.1.0`                                           |
| `@capacitor/app`                    | 8.1.2 (all)              | 9.0.2     | `>=9`                  |                                                                |
| `@capacitor/clipboard`              | — / 8.0.1 / —            | 9.0.2     | `>=9`                  |                                                                |
| `@capacitor/file-viewer`            | 2.0.5 / — / —            | **3.0.0** | `>=9`                  | Not numbered with Capacitor                                    |
| `@capacitor/filesystem`             | 8.1.x (all)              | 9.0.0     | `>=9`                  |                                                                |
| `@capacitor/haptics`                | 8.0.2 / 8.0.2 / —        | 9.0.0     | `>=9`                  |                                                                |
| `@capacitor/inappbrowser`           | 4.1.1 / — / —            | **5.0.0** | `>=9`                  | The 5.0 breaking change (location permissions) is Android-only |
| `@capacitor/keyboard`               | 8.0.6 / 8.0.6 / —        | 9.0.0     | `>=9`                  |                                                                |
| `@capacitor/network`                | 8.0.1 / — / —            | 9.0.2     | `>=9`                  |                                                                |
| `@capacitor/preferences`            | 8.0.1 (all)              | 9.0.2     | `>=9`                  |                                                                |
| `@capacitor/share`                  | 8.0.3 / 8.0.3 / —        | 9.0.2     | `>=9`                  |                                                                |
| `@capacitor/splash-screen`          | 8.0.2 / — / —            | 9.0.2     | `>=9`                  | The fade default change is Android-only                        |
| `@capacitor/status-bar`             | 8.0.4 / 8.0.4 / —        | 9.0.2     | `>=9`                  |                                                                |
| `@capgo/capacitor-passkey`          | — / — / 8.5.10           | 9.0.0     | `^9.0.0`               | **Capacitor 9 only**                                           |
| `capacitor-secure-storage-plugin`   | — / — / 0.14.2           | 0.15.0    | `>=9`                  | **Capacitor 9 only**, despite being a 0.x minor                |
| `@capacitor-community/sqlite`       | 8.1.1 / 8.1.1 / 8.1.1    | 8.1.1     | `>=8`                  | **No v9 yet**                                                  |
| `@capacitor-firebase/messaging`     | 8.6.0 / 8.6.0 / —        | 8.7.0     | `>=8`                  | **No v9 yet.** Peers `firebase ^12.6.0`                        |
| `@capawesome/capacitor-file-picker` | 8.1.1 / 8.1.1 / —        | 8.1.1     | `>=8`                  | **No v9 yet**                                                  |
| `@capawesome/capacitor-live-update` | 8.10.0 / 8.8.2 / 8.8.2   | 8.10.0    | `>=8`                  | **No v9 yet**                                                  |

**Plugins still on 8.x:** sqlite, firebase-messaging, file-picker and live-update peer on
`@capacitor/core >=8`, so npm installs them alongside 9 without complaint. Each one's
`Package.swift` depends on `capacitor-swift-pm` (`from: "8.0.0"`) for the `Capacitor` and `Cordova`
products. In Capacitor 9, `cap sync` rewrites each plugin's package to point at the local
`node_modules/@capacitor/ios` package, and it warns that the plugin was built for another major.
The `@capacitor/ios@9.1.1` `Package.swift` still vends a `Cordova` product, so the rewritten
plugins should resolve. **Whether they compile against Capacitor 9's Swift API is unverified.**
That is the main go/no-go gate (see Phase 1, step 6). If a plugin fails to compile, that is a
blocker: wait for the plugin's v9 release rather than patching inside `node_modules`.

Live update is the plugin that matters most. If it is broken, OTA delivery to the new build is
broken too. Test its apply, `ready()` and rollback paths on a device (Phase 1, step 7).

## `.ncurc.cjs` review

The three configs have drifted:

- **game-shelf** uses `target` only. Angular, angular-eslint and `@ionic/*` are held at minor, and
  so are `typescript` (patch) and `firebase` (minor).
- **go-gather** and **poke-tcg** use `target` plus a `filterResults` that pins the majors in
  `ANGULAR_MAJOR = 22`, `IONIC_MAJOR = 9` and `IONIC_ANGULAR_TOOLKIT_MAJOR = 13`. go-gather also
  holds `firebase`. poke-tcg has no firebase.
- The shared base, `@thetigeregg/ncu-config@3.1.0`, holds `@types/node*` at minor and `npm` at
  minor (npm 12 blocks install scripts). Everything else targets `latest`.

Findings for this upgrade:

1. **None of the three holds Capacitor.** With no flags, a plain `ncu --deep` proposes every
   Capacitor 9 major, plus `@capgo/capacitor-passkey@9` and `capacitor-secure-storage-plugin@0.15`
   in poke-tcg. That last one is a 0.x minor, so a major-based hold would miss it. For Phase 0, use
   CLI flags rather than editing the config (commands below).
2. **Decide whether to add a permanent Capacitor hold** in Phase 2, after the upgrade. Capacitor majors
   move through `npx cap migrate` the way Angular majors move through `ng update`, so they fit the
   existing "move majors on purpose" rule. A suggested rule, added to all three repos the same way:

   ```js
   const isCapacitorPackage = (name) =>
     name.startsWith('@capacitor/') ||
     name.startsWith('@capacitor-community/') ||
     name.startsWith('@capacitor-firebase/') ||
     name.startsWith('@capawesome/') ||
     name.startsWith('@capgo/capacitor-') ||
     name.startsWith('capacitor-');

   // in target():
   // Capacitor majors move together via `npx cap migrate` (native shell + TestFlight),
   // so ncu only proposes minors and patches within the installed major.
   if (isCapacitorPackage(name)) {
     return 'minor';
   }
   ```

   `target: 'minor'` is relative to each package's installed version, so `file-viewer` (3.x) and
   `inappbrowser` (5.x) work without special cases. Don't add these packages to go-gather or
   poke-tcg's `filterResults` major pins: the plugin majors don't line up with Capacitor's.
   Caveat: a minor hold can't stop a 0.x minor such as `capacitor-secure-storage-plugin` 0.14 →
   0.15, because ncu treats 0.x minors as minors. The `--target latest` report step catches it.

3. **Keep the `firebase` hold.** firebase 13.4.0 is out, but `@capacitor-firebase/messaging@8.7.0`
   still peers on `firebase ^12.6.0`. When its v9 ships, check that peer range and drop the hold if
   it accepts 13. go-gather's comment says "8.6.0": update it to the version installed after
   Phase 0.
4. **The `typescript`, Angular and Ionic rules** aren't affected by Capacitor 9. Leave them alone.
5. **The `npm` hold in the shared base** stays. The Capacitor 9 guide calls out npm 12's blocked
   install scripts. npm 11.19 already prints `install-scripts … not yet covered by allowScripts`
   warnings. Those are informational until npm 12.
6. **`@types/node` mismatch (already there, out of scope):** go-gather and poke-tcg use
   `@types/node ^26` while running Node 24. game-shelf uses `^24`. The base minor hold keeps the
   mismatch in place. Fix it separately if you want; it doesn't block Capacitor 9.

## Phase 0: dependency pass, Capacitor held at 8.x

Branch: `chore/capacitor-9` from an up-to-date `main`. Follow the standard dependency flow, with
these Capacitor-specific flags.

1. **ncu, excluding Capacitor majors.** The reject list must also cover the plugins that only
   support Capacitor 9:

   ```sh
   CAP='/^(@capacitor|@capacitor-community|@capacitor-firebase|@capawesome)\/|^@capgo\/capacitor-|^capacitor-/'
   npx npm-check-updates --deep --reject "$CAP"            # review
   npx npm-check-updates --deep --reject "$CAP" -u
   npx npm-check-updates --deep --filter "$CAP" --target minor     # 8.x minors and patches only
   npx npm-check-updates --deep --filter "$CAP" --target minor -u
   npx npm-check-updates --deep --target latest            # report what is held, change nothing
   ```

   Check the `--filter … --target minor` output. It must not propose
   `capacitor-secure-storage-plugin@0.15.x`, which needs core 9. If it does, revert that line.

2. Run `npm install` in every folder that has its own lockfile. For lockstep ERESOLVE failures,
   delete only that family's lockfile entries and `node_modules` folders, then reinstall. Never use
   `--force` or `--legacy-peer-deps`.
3. Read the release notes for every non-trivial bump, and run `npm audit` and `npm audit fix`
   (never `--force`). Check that audit fix moved versions **up**: a known `tar` advisory reaches us
   through `@capacitor/cli` 8, and audit fix "fixes" it with a downgrade.
4. Cross-check against Dependabot: open PRs and alerts, Docker base images, GitHub Actions versions,
   and `bundle lock --update <gem> --conservative` in `ios/`.
5. Validate with the full root suite (`lint`, `test`, `build`), because `package.json` changed.
   If any Capacitor 8 version moved, also run `npm run sync:ios:local` and do a simulator build of
   both schemes (Phase 1, step 6). PR CI doesn't compile iOS.
6. Commit as `chore(deps): …`. Don't open the PR yet: Phase 1 goes on the same branch.

## Phase 1: Capacitor 9 upgrade

Same branch, on top of the Phase 0 commit.

### Step 1: Start clean and build the web assets

`cap migrate` finishes by running `cap sync`, which copies `webDir`. Build first so sync has
something to copy:

```sh
git status                 # must be clean: migrate edits pbxproj, Swift and xcconfig files in place
npm run build:ios:local    # game-shelf's webDir is www/browser; go-gather and poke-tcg use www
```

### Step 2: Install Capacitor 9 packages

Update the CLI, core, ios and every **official** plugin in one install. Use each repo's existing
specifier style: game-shelf pins `@capacitor/core` and `@capacitor/cli` exactly, and go-gather pins
`app`, `haptics`, `keyboard` and `status-bar` exactly.

```sh
# game-shelf
npm i -D @capacitor/cli@^9
npm i @capacitor/core@^9 @capacitor/ios@^9 @capacitor/app@^9 @capacitor/filesystem@^9 \
  @capacitor/haptics@^9 @capacitor/keyboard@^9 @capacitor/network@^9 @capacitor/preferences@^9 \
  @capacitor/share@^9 @capacitor/splash-screen@^9 @capacitor/status-bar@^9 \
  @capacitor/file-viewer@^3 @capacitor/inappbrowser@^5

# go-gather
npm i -D @capacitor/cli@^9
npm i @capacitor/core@^9 @capacitor/ios@^9 @capacitor/app@^9 @capacitor/clipboard@^9 \
  @capacitor/filesystem@^9 @capacitor/haptics@^9 @capacitor/keyboard@^9 @capacitor/preferences@^9 \
  @capacitor/share@^9 @capacitor/status-bar@^9

# poke-tcg (its third-party plugins only support 9, so they move in the same install)
npm i -D @capacitor/cli@^9
npm i @capacitor/core@^9 @capacitor/ios@^9 @capacitor/app@^9 @capacitor/filesystem@^9 \
  @capacitor/preferences@^9 @capgo/capacitor-passkey@^9 capacitor-secure-storage-plugin@^0.15
```

Before you run these, check `npm view <pkg> dist-tags` for sqlite, firebase-messaging, file-picker
and live-update. If a v9 has shipped, add it to the same install. After installing, run
`npm ls @capacitor/core` and confirm a single 9.x version is installed and nothing is marked
invalid.

### Step 3: Run `npx cap migrate`

```sh
git show HEAD:package-lock.json > /tmp/lock-before-migrate.json   # for the lockfile check below
npx cap migrate --noprompt --packagemanager npm 2>&1 | tee /tmp/cap-migrate.log
```

**Then restore `package.json` and the lockfile, and redo step 2's install.** The migrator runs its
own `npm install`, which rewrites the Capacitor specifiers to `^9.0.0` (dropping exact pins) and
churns unrelated packages in the lockfile. In game-shelf it moved 260 entries, including a rolldown
downgrade inside `@angular/build`. Restore with `git checkout HEAD -- package.json package-lock.json`,
run `npm ci`, repeat step 2, then diff resolved versions against the saved lockfile. Only
`@capacitor/*` packages (plus the CLI's new `agent-cli-detector`) should move. The migrator's native
edits are unaffected by this.

Expect these harmless log lines: a JDK 21 warning (Android only), "not intended for use in a
mono-repo environment" (our package folders each have their own lockfile, so the root is a normal
app), and an npm "Blocked Install Scripts" list (npm 11 already prints it on every install).

Read the whole log. Below is what each migrator step does to **these** repos, based on a read of
the 9.1.1 source.

| Migrator step                   | What happens here                                                                                                                                                                                                                                                     | Follow-up                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| npm install of official plugins | Rewrites the specifiers and churns the lockfile                                                                                                                                                                                                                       | Restore and reinstall (see above)                                                                        |
| Deployment target → 16.0        | Replaces **every** `IPHONEOS_DEPLOYMENT_TARGET` in `project.pbxproj`                                                                                                                                                                                                  | Check with `grep -c 'IPHONEOS_DEPLOYMENT_TARGET = 16.0'` (expect 6)                                      |
| `AppDelegate.swift`             | All three have custom code (push forwarding, and game-shelf's `NativeLogStore`), so it is **converted in place**, not replaced                                                                                                                                        | Check it against [the target shape](#step-4-fix-up-the-swift-entry-point)                                |
| Remove `debug.xcconfig`         | game-shelf and go-gather: the file only sets `CAPACITOR_DEBUG`, so it is deleted and its `baseConfigurationReference` removed from **every** configuration that uses it. poke-tcg: the file also has `#include? "passkey.xcconfig"`, so it is **kept** with a warning | poke-tcg: delete only the `CAPACITOR_DEBUG = true` line, and keep the include and both config references |
| Recommended project settings    | Writes the 5 settings, including `ENABLE_USER_SCRIPT_SANDBOXING = YES` (SPM), into every configuration                                                                                                                                                                | Safe: there are no Run Script phases                                                                     |
| SwiftUI entry point             | Writes `App.swift` and `CapacitorView.swift`, and deletes `Main.storyboard`                                                                                                                                                                                           | **Known gaps below**                                                                                     |
| Info.plist update               | Looks for `App/Info.plist`, **which these repos don't have**. Expect `Info.plist not updated` and `CAPACITOR_DEBUG not removed from Info.plist` warnings                                                                                                              | Fix it by hand (step 5)                                                                                  |
| `CapApp-SPM/.gitignore`         | Adds `/Package.resolved`                                                                                                                                                                                                                                              | Commit it                                                                                                |
| `cap sync`                      | Regenerates `CapApp-SPM/Package.swift` to point at `symlinks/capacitor-ios`, drops the `Cordova` product, raises the platform to `.iOS(.v16)`, and rewrites v8 plugin packages (with a warning)                                                                       | Commit the `CapApp-SPM/symlinks/capacitor-ios` symlink (relative, by design)                             |

**Known migrator gaps for this architecture:**

1. **New files go to only one target.** The migrator registers `App.swift` and `CapacitorView.swift`
   (and `SceneDelegate.swift` if it creates one) with `project.getFirstTarget()`. These repos have
   two app targets, `App DEV` and `App PROD`. Add the files to the other target's Sources build phase
   (in Xcode: File inspector → Target Membership, tick both). Verify:

   ```sh
   grep -c 'App.swift in Sources' ios/App/App.xcodeproj/project.pbxproj            # expect 2
   grep -c 'CapacitorView.swift in Sources' ios/App/App.xcodeproj/project.pbxproj  # expect 2
   grep -c 'SceneDelegate.swift in Sources' ios/App/App.xcodeproj/project.pbxproj  # expect 2 (unchanged)
   ```

2. **`Main.storyboard` is in both targets' Resources phases.** Each repo has two
   `Main.storyboard in Resources` build files. Confirm both are gone:
   `grep -c Main.storyboard ios/App/App.xcodeproj/project.pbxproj` should print 0.
3. **SceneDelegate is not template-shaped.** If the migrator decides it carries custom code, it
   keeps it rather than emptying it. A `SceneDelegate` that still implements
   `scene(_:openURLContexts:)` or `scene(_:continue:)` **silently stops `.onOpenURL` and
   `.onContinueUserActivity` from firing**. Empty it by hand (step 4).
4. **It may skip the AppDelegate rewrite entirely.** That happens if it decides the AppDelegate
   "manages its own UIWindow" (the `var window`). Then it prints manual steps instead. Either way,
   step 4 defines the end state.

If a migrator step fails partway, run `npx cap migrate` again: each step is idempotent. Note that a
rerun also writes the recommended build settings again.

### Step 4: Fix up the Swift entry point

The end state for all three repos:

**`App.swift`**: the migrator's template. Add app-specific URL routing only if the repo has any
(none of the three does today).

**`CapacitorView.swift`**

- go-gather and poke-tcg: the template, returning `CAPBridgeViewController()`.
- **game-shelf: return `MainViewController()`.** That subclass lives in
  `CapApp-SPM/Sources/CapApp-SPM/MainViewController.swift` and registers the local
  `NativeLoggerPlugin`. Keep `import CapApp_SPM` in this file. Without this change, the native
  logger silently disappears.

```swift
import SwiftUI
import Capacitor
import CapApp_SPM

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
```

**`SceneDelegate.swift`**: empty in all three. The window setup moves to `App.swift`, URL and
activity forwarding moves to the scene modifiers, and the `SceneDelegateProxy.shared.scene(…willConnectTo…)`
launch-URL call is now handled by those modifiers.

```swift
import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
```

**`AppDelegate.swift`**

- Remove `@UIApplicationMain` (Swift 6 rejects it). **Don't** replace it with `@main`.
- Change `class AppDelegate: UIResponder, …` to `class AppDelegate: NSObject, UIApplicationDelegate`,
  and remove `var window`.
- Delete the five empty `applicationWillResignActive`, `…DidEnterBackground`,
  `…WillEnterForeground`, `…DidBecomeActive` and `…WillTerminate` stubs. They have no code in any
  of the three repos.
- `configurationForConnecting`: use `UISceneConfiguration(name: nil, …)`, with
  `delegateClass = SceneDelegate.self`.
- Add `application(_:supportedInterfaceOrientationsFor:)`, forwarding to
  `ApplicationDelegateProxy.shared`.
- **Keep** the push forwarding in game-shelf and go-gather:
  `didRegisterForRemoteNotificationsWithDeviceToken`, `didFailToRegisterForRemoteNotificationsWithError`
  and `didReceiveRemoteNotification`. These are app-level callbacks that `@UIApplicationDelegateAdaptor`
  still delivers, and `@capacitor-firebase/messaging` depends on them.
- **Keep** game-shelf's `NativeLogStore` calls in `didFinishLaunchingWithOptions`, and keep
  `import CapApp_SPM`.

Then scan for patterns from the guide's custom-code audit:

```sh
grep -rn -E 'UIWindow\(|applicationState|tmpWindow|TmpViewController|handleOpenUrl|CAPACITOR_DEBUG|UIApplicationMain' \
  ios/App/App ios/App/CapApp-SPM/Sources
```

Expect no matches, apart from `UIWindow?` in the orientation-forwarding signature.

### Step 5: Generated Info.plists

`INFOPLIST_FILE` is `App/Info.dev.plist` or `App/Info.prod.plist`. Both are **generated** by
`scripts/generate-ios-info-plists.mjs` from `Info.shared.plist` plus `Info.{dev,prod}.overlay.plist`.
Never hand-edit the generated files.

1. In `ios/App/App/Info.shared.plist`:
   - Reduce `UIApplicationSceneManifest` to `UIApplicationSupportsMultipleScenes = false`, and delete
     `UISceneConfigurations`.
   - Delete `UIMainStoryboardFile`.
   - Delete the `CAPACITOR_DEBUG` key. Debug builds now check the `DEBUG` compilation condition
     directly, and web inspection stays on in Debug.
   - Leave `UILaunchStoryboardName` alone.
2. Check that neither overlay brings those keys back: `grep -n -E 'UIMainStoryboardFile|CAPACITOR_DEBUG|UISceneConfigurations' ios/App/App/Info.*.overlay.plist`.
3. In `scripts/generate-ios-info-plists.mjs`, remove `'CAPACITOR_DEBUG'` and `'UIMainStoryboardFile'`
   from `INFO_PLIST_KEY_ORDER`, and update `generate-ios-info-plists.test.mjs` if it asserts on them.
4. Run `npm run generate:ios-info-plists` and commit the regenerated `Info.dev.plist` and
   `Info.prod.plist`.

### Step 6: Resolve packages and build locally

PR CI runs on ubuntu and **doesn't compile iOS**, so this step is the real gate.

```sh
npm run sync:ios:local
SPM_CACHE=$(mktemp -d)
xcodebuild -resolvePackageDependencies -project ios/App/App.xcodeproj -scheme 'App PROD' \
  -clonedSourcePackagesDirPath "$SPM_CACHE"
for scheme in 'App DEV' 'App PROD'; do
  xcodebuild -project ios/App/App.xcodeproj -scheme "$scheme" \
    -destination 'generic/platform=iOS Simulator' -clonedSourcePackagesDirPath "$SPM_CACHE" build
done
```

- Commit `App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`. The
  `capacitor-swift-pm` pin disappears, and the firebase-ios-sdk pins stay. If
  `CapApp-SPM/Package.resolved` was ever committed, run `git rm --cached` on it.
- **Go/no-go:** if any v8-only plugin (sqlite, firebase-messaging, file-picker, live-update) fails to
  compile, stop. Record a blocker naming the plugin, the error and the upstream issue. Don't patch
  `node_modules`, and don't add `forceCordovaInclusion` to work around it.
- If Xcode fails to resolve packages, reset the caches: File → Packages → Reset Package Caches, or
  delete `~/Library/Caches/org.swift.swiftpm` and the project's DerivedData.

### Step 7: Repo-specific code and config

| Item                                                    | game-shelf                                                                                                                                                                                                                 | go-gather                                                                                                           | poke-tcg                                                                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `cap run` live-reload flags → `--url`                   | **Yes.** In `scripts/run-ios.mjs`, `buildCapLiveReloadArgs` passes `--live-reload --host <lan> --port <p>`. Change it to `--url http://<lan>:<p>` (use the dev server's real scheme) and update `scripts/run-ios.test.mjs` | Not used (grep is clean)                                                                                            | Not used (grep is clean)                                                                                                              |
| `FirebaseMessaging.presentationOptions: [..., 'alert']` | Keep it. The guide's `alert` removal applies to `@capacitor/push-notifications`, and `@capacitor-firebase/messaging@8` only has `badge`, `sound`, `alert` and `criticalAlert`. Look again when its v9 ships                | Same                                                                                                                | N/A                                                                                                                                   |
| `SplashScreen.launchFadeOutDuration: 300`               | It is already explicit, and the default change is Android-only                                                                                                                                                             | N/A                                                                                                                 | N/A                                                                                                                                   |
| Universal links and URL schemes                         | Verify cold and warm launch (step 8)                                                                                                                                                                                       | Verify                                                                                                              | **Verify carefully**: passkeys use associated domains (`webcredentials:$(PASSKEY_DOMAIN)`). Check whether `applinks:` is also present |
| xcconfig                                                | `debug.xcconfig` is deleted                                                                                                                                                                                                | `debug.xcconfig` is deleted                                                                                         | `debug.xcconfig` is kept, minus `CAPACITOR_DEBUG`. `release.xcconfig` is untouched                                                    |
| Native-shell release gate                               | `scripts/ios-testflight-should-deploy.mjs` already matches `@capacitor*/`, `@capawesome/` and `@capacitor-firebase/`                                                                                                       | Same script. It has no explicit `@capacitor-firebase/` entry, but `@capacitor(?:-[a-z0-9-]+)?\/` already matches it | `scripts/ios-release-gate.mjs` `NATIVE_PACKAGE` covers `@capgo/` and `capacitor-*`                                                    |
| Docs that mention the old setup                         | Run `grep -rn -E 'Capacitor 8                                                                                                                                                                                              | iOS 15                                                                                                              | debug.xcconfig                                                                                                                        | Main.storyboard | live-reload | capacitor-swift-pm' docs README.md` and update | Same | Same (`docs/ios.md` covers passkeys and OTA) |

**OTA safety:** each manifest is served at `/ota/ios/{CFBundleVersion}/manifest.json`, and its
`nativeBuildNumber` must match the device's build number. A web bundle built against Capacitor 9
can therefore never reach a Capacitor 8 binary. The release-gate scripts treat `@capacitor/*`
changes as native-shell changes: they skip OTA and trigger TestFlight. After the release, confirm
that TestFlight ran, OTA was skipped, and `IOS_OTA_NATIVE_BUILD_NUMBER` moved to the new build.

### Step 8: Validate

1. Run the full root suite: `npm run lint`, `npm run test` and `npm run build`. This change is
   cross-cutting (`package.json`, the native project and scripts). Also run the `node --test` tests
   for any changed `scripts/*.mjs`.
2. Run the simulator builds of both schemes from step 6.
3. Run the iOS checklist on a device. App DEV is enough for most items. Use App PROD for live update.
   - [ ] Builds on Xcode 27 with no duplicate entry point error. The app launches and renders.
   - [ ] Backgrounding and foregrounding fire the JS `pause` and `resume` events (the `App` plugin).
   - [ ] Push: permission prompt, an FCM token is issued (APNs forwarding through the delegate
         adaptor), and a foreground notification shows. Tapping a notification routes correctly
         (game-shelf, go-gather).
   - [ ] URL scheme and universal links, **cold** (app killed) and **warm**: `appUrlOpen` fires and
         `App.getLaunchUrl()` returns the URL. The cold case comes through `.onContinueUserActivity`.
   - [ ] poke-tcg: passkey registration and sign-in still work (associated domains).
   - [ ] Live update (App PROD): a staged bundle applies, `ready()` is called, and a bundle that
         never calls `ready()` rolls back.
   - [ ] SQLite: existing data in `Library/CapacitorDatabase` survives the upgrade (install over the
         previous TestFlight build, don't do a fresh install).
   - [ ] Splash hides, the keyboard behaves, and status bar style is right. game-shelf: file viewer,
         in-app browser, network status. game-shelf and go-gather: file picker and share.
         go-gather: clipboard. poke-tcg: secure storage read and write.
   - [ ] game-shelf: native logs still record. `NativeLoggerPlugin` is registered through
         `MainViewController`, and the previous-session crash warning works.
   - [ ] Debug build: Safari Web Inspector can still attach, which checks the `CAPACITOR_DEBUG`
         removal.
   - [ ] Orientation stays correct after rotating.
4. Commit as `build(ios): upgrade to Capacitor 9`. Then run the code review, update the branch,
   open the PR and watch the checks. The first
   TestFlight run after merge is the real CI proof that iOS compiles. Watch its duration against the
   60-minute limit.

## Phase 2: Follow-up sweep

1. Run `npx npm-check-updates --deep` again, plus the `--target latest` report. Anything that moved
   because of Capacitor 9's own dependencies goes in the same PR, as its own commit. `@capacitor/cli` 9 still
   depends on `tar ^7.5.3`, so the `tar` alerts that need tar 8 stay open after the upgrade (see
   [Lessons learned](#lessons-learned)). Run `npm audit` and record the result.
2. If you agreed to it, add the Capacitor hold to `.ncurc.cjs` in all three repos (see
   [the `.ncurc.cjs` review](#ncurccjs-review), finding 2).
3. Track the plugins still on 8.x. When sqlite, firebase-messaging, file-picker or live-update
   publishes a v9:
   - Bump it. That is a native-shell change, so it ships through TestFlight.
   - firebase-messaging v9: check its `firebase` peer range and drop the `firebase` ncu hold if 13
     is accepted. Check whether `alert` gave way to `banner` and `list`.
   - Once every plugin is on v9, `cap sync` should stop warning about other majors.

## Rollback

Revert the Capacitor 9 commit (or the whole PR, if it was squash-merged) and release. The revert is a native-shell change too, so it produces a
new TestFlight build on Capacitor 8 with a higher build number. OTA manifests are keyed by build
number, so neither shell gets the other's web bundles. Data in SQLite, Preferences and secure
storage is not migrated by Capacitor 9, so the revert leaves it intact.

## Per-repo checklist

| Step                                                                    | game-shelf | go-gather | poke-tcg |
| ----------------------------------------------------------------------- | ---------- | --------- | -------- |
| Phase 0: deps commit validated (Capacitor held)                         | ☐          | ☐         | ☐        |
| Capacitor 9 packages installed, single `@capacitor/core`                | ☐          | ☐         | ☐        |
| `cap migrate` log reviewed                                              | ☐          | ☐         | ☐        |
| `App.swift` and `CapacitorView.swift` in **both** targets               | ☐          | ☐         | ☐        |
| `CapacitorView` returns `MainViewController()`                          | ☐          | n/a       | n/a      |
| `SceneDelegate` emptied, `AppDelegate` in its target shape              | ☐          | ☐         | ☐        |
| `Main.storyboard` fully gone (0 pbxproj hits)                           | ☐          | ☐         | ☐        |
| Deployment target 16.0 (6×), `CapApp-SPM` `.v16`                        | ☐          | ☐         | ☐        |
| `debug.xcconfig` deleted, or poke-tcg's `CAPACITOR_DEBUG` line removed  | ☐          | ☐         | ☐        |
| Info.shared.plist and the generator updated, plists regenerated         | ☐          | ☐         | ☐        |
| `symlinks/capacitor-ios`, `.gitignore` and `Package.resolved` committed | ☐          | ☐         | ☐        |
| `run-ios.mjs` uses `--url`                                              | ☐          | n/a       | n/a      |
| Simulator builds of both schemes                                        | ☐          | ☐         | ☐        |
| Device checklist                                                        | ☐          | ☐         | ☐        |
| TestFlight ran, OTA skipped, OTA build number advanced                  | ☐          | ☐         | ☐        |
| Phase 2 sweep, `.ncurc.cjs` decision applied                            | ☐          | ☐         | ☐        |

## Lessons learned

Add findings here after each repo's upgrade (what the migrator actually did, surprises, build
times) so the next repo can rely on them.

### game-shelf (2026-12-08)

- **Migrator, target membership:** `App.swift` and `CapacitorView.swift` went into **App DEV only**
  (the project's first target). App PROD, the TestFlight target, was missing them. Added by hand
  (two `PBXBuildFile` entries and two Sources-phase entries).
- **Migrator, pbxproj formatting:** the `xcode` library it uses rewrote `LastSwiftUpdateCheck` and
  `LastUpgradeCheck` from `0920` to `920`, and wrote the new file references with non-Xcode fields
  (`explicitFileType = undefined; includeInIndex = 0`). Both reverted to Xcode's normal form.
- **Migrator, Swift:** it reported `SceneDelegate.swift carries code of your own, so it was kept`
  and converted `AppDelegate.swift` in place. It removed `@UIApplicationMain`, `UIResponder` and
  `var window`, and added the orientation forward, but left the empty lifecycle stubs and the
  `"Default Configuration"` scene name. Both files were finished by hand as described in step 4.
- **Migrator, debug.xcconfig:** deleted, and every `baseConfigurationReference` to it was removed
  from all configurations of both targets. Nothing to fix.
- **Migrator, Info.plist:** two warnings, as expected. Fixed in `Info.shared.plist` and the
  generator, whose tests also needed updating: one asserted on the old scene manifest, one on
  `CAPACITOR_DEBUG`.
- **`cap sync` with plugins still on 8.x:** it warns `<plugin> is built for Capacitor 8, it might cause
issues` and rewrites each plugin's `Package.swift` **inside `node_modules`** to point at
  `ios/App/CapApp-SPM/symlinks/capacitor-ios`. CI runs `cap sync` before `xcodebuild`, so CI gets
  the same rewrite.
- **Go/no-go:** sqlite 8.1.1, firebase-messaging 8.7.0, file-picker 8.1.1 and live-update 8.10.0
  all compile against Capacitor 9.1.1. App DEV and App PROD simulator builds succeeded, with no
  warnings in app sources (the new warnings come from plugin sources).
- **Build time:** App DEV took 74 s with a warm SPM cache (Capacitor now compiles from source), and
  App PROD took 17 s after that.
- **Simulator smoke test:** the local (`ios-local`) build stays on the splash screen when the
  worktree's backend stack isn't running. **Capacitor 8 behaves the same way**, so compare against
  a baseline build before calling it a regression. With the stack down, the console stops after
  `⚡️ Loading app at capacitor://localhost...` on both versions.
- **`tar`:** audit fix moved `tar` from 7.5.22 to 7.5.24, which closes one alert. The rest need
  tar 8, and `@capacitor/cli` 9 still depends on `tar ^7.5.3`, so they stay open. They would need an
  `overrides` entry, which is your decision.
- **Status bar under SwiftUI (checked after code review):** Capacitor 9 forwards orientation from
  the hosting controller but has no explicit status bar forward, which raised the worry that
  `StatusBar.setStyle` stops working. It doesn't: with `plugins.StatusBar.style: 'DARK'` set
  temporarily in the synced `ios/App/App/capacitor.config.json`, the simulator showed white status
  bar text. A quick way to recheck in another repo: edit that gitignored file, build, take a
  screenshot, then run `npx cap copy ios`.
- **Cold-launch links:** the empty `SceneDelegate` plus `configurationForConnecting` is the
  official Capacitor 9 template, and `SceneDelegateProxy` holds link deliveries until the bridge
  view appears. Code review flagged it anyway. It is verified only on a device (step 8, cold and
  warm).
- **`--url` with IPv6:** `cap run` validates `--url` with `new URL()`, so an IPv6 `IOS_LAN_HOST`
  must be bracketed. `buildDevServerUrl` in `scripts/run-ios.mjs` handles this.
- **Docs:** `docs/ios-multi-environment.md` described `cap run --live-reload`, and was updated to
  `--url`.
