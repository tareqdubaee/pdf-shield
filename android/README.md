# PDF Shield for Android

This is a separate native Android app. The existing browser/PWA files in the repository are unchanged.

The app uses the Android SDK and PDFBox-Android for local PDF processing. It supports merging PDFs, extracting page ranges, splitting every page into a ZIP, compressing PDFs, converting images to PDF, capturing a scan, and saving or sharing results. Selected documents are processed on-device and are not uploaded.

## Build

Open the `android` directory in Android Studio, allow Gradle sync to finish, then run the `app` configuration on an Android 6.0+ device or emulator. The project uses Java 17 and Android SDK 35. To build a debug APK from a terminal, run `./gradlew :app:assembleDebug` from this directory.

PDF compression compares a structural rewrite and a rasterized version against the original, then keeps the smallest. Rasterized pages may no longer contain selectable text.
