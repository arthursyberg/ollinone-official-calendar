# Flutter for the mobile Sister App

We chose **Flutter** in `mobile/` (targeting iOS 16+ and Android API 26+) for the mobile **Sister App** instead of separate native SwiftUI and Kotlin apps or a web wrapper. Sharing one Dart codebase lets both platforms render the exact **Studio Paper** identity—bundled Fraunces typography, **Cover** token scope, **Marker** highlights, and opaque OKLab **Event Tints**—with zero visual drift, while keeping the iOS target buildable on macOS with a free Xcode Personal Team.

## Considered Options

- **Native SwiftUI (+ separate Android app later)**: Rejected because duplicating the custom **Studio Paper** theme, OKLab color mixing, and calendar grid across two native UI toolkits doubles maintenance and risks visual drift between platforms.
- **PWA / Capacitor web wrapper**: Rejected because `web/src/styles.css` is built for desktop (`min ~1024px`, no phone layout) and a native **Sister App** needs first-class mobile navigation, system-browser OIDC, and secure token storage.

## Consequences

- `mobile/` introduces a Flutter/Dart toolchain alongside the Node/TypeScript workspace; CI and local mobile builds require the Flutter SDK (plus Xcode on macOS for iOS).
- Signing iOS with a free Xcode Personal Team restricts entitlements (no Push Notifications, Associated Domains, or App Groups), which aligns with Calendar's no-push household model and uses `flutter_secure_storage` + system-browser OIDC instead of universal links.
