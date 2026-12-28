# How to Get an Installable Android `.apk` for Whispr (100% Free)

Because your Windows PC doesn't have Android Studio / Java SDK installed, here are the **two easiest 100% free ways** to generate a real installable `Whispr.apk` file in 1–2 minutes:

---

## Option 1: Fastest (30 Seconds — Zero Accounts) via Microsoft PWABuilder

1. Make sure you've uploaded the latest `whispr-app` folder to **Netlify Drop** (or GitHub Pages / Cloudflare Pages) and copy your `https://...` URL.
2. Go to **[pwabuilder.com](https://www.pwabuilder.com)** in your browser.
3. Paste your Whispr `https://...` link and click **Start**.
4. Click **Package for Stores** → choose **Android** → click **Generate Package** → **Download Package**.
5. Inside the downloaded ZIP, grab the **`.apk`** file, send it to both Android phones, and tap to install!

*(Tip: Claim your Netlify site for free or host on GitHub Pages so the URL inside the APK never expires.)*

---

## Option 2: 100% Standalone Native `Whispr-Android.apk` (Zero Hosting Needed!) via Free GitHub Actions

We included a complete native Android project (`android-apk/`) + an automatic free cloud APK builder (`.github/workflows/build-android-apk.yml`) that bundles Whispr **directly inside the APK** (so it works offline and never needs Netlify!).

1. Create a free repository at **[github.com/new](https://github.com/new)** (e.g., `whispr-app`).
2. Upload all files inside `whispr-app` (including the `.github` and `android-apk` folders) to your repo.
3. Open the **Actions** tab in your GitHub repo — GitHub automatically builds **`Whispr-Android.apk`** on its free cloud servers (~90 seconds).
4. Click the finished build → download **`Whispr-Android-APK`** → unzip and install `Whispr-Android.apk` on both Android phones!

*(On Android, if prompted "Install unknown apps", tap **Settings → Allow from this source** and tap **Install**.)*

---

## Quick Tip: Why Chrome Sometimes Doesn't Show "Install App" on Android
- Make sure you open the link in **Google Chrome** (not inside WhatsApp/Telegram's built-in mini-browser — tap `⋮ → Open in Chrome`).
- On Chrome, tap the **`⋮`** menu in the top-right → tap **Add to Home screen** → choose **Install** (or **Create shortcut**).
