# Whispr — Private Messenger for Two

**Whispr** is a **100% free, zero-signup**, installable WhatsApp-style mobile app built exclusively for **2 members**.

- **Zero backend account needed** — connects two phones anywhere in the world immediately using free encrypted WebSocket relays (`broker.emqx.io` / `broker.hivemq.com`) with **AES-256-GCM end-to-end encryption** and on-device chat history.
- **No credit card, no API keys, no app store fees.**

---

## Features

- **Strictly 2 Members** — Member 1 & Member 2 seats locked behind your shared Secret Room Code.
- **End-to-End Encrypted (AES-256-GCM)** — Every message, photo, voice note, name, reaction, and online status is encrypted on your phone before transmission.
- **WhatsApp-Grade Chat Experience**:
  - Real-time delivery (`✓` sent, `✓✓` delivered, blue `✓✓` read receipts)
  - Live `online`, `typing…`, `recording audio…`, and `last seen` presence
  - Photo sharing with auto-compression, captions, and fullscreen viewer
  - Voice messages with waveform player and `1x / 1.5x / 2x` speed toggle
  - Swipe-right or tap to Reply/Quote, Emoji Reactions (`❤️ 😂 😮 😢 🙏 👍`), Edit message, Delete for Everyone, Starred messages, and in-chat Search
  - Dark & Light WhatsApp themes, 4 chat wallpapers, and a 4-digit App PIN Lock
- **Offline Delivery & Local History** — Your full chat stays saved on your phone, and undelivered messages wait in an encrypted outbox until your partner opens Whispr.

---

## Step 1: Test on Your PC Right Now

Double-click **`Start-Whispr.bat`** (or **`preview.html`**) to open the **Live 2-Phone Simulator** (Alex & Maya side-by-side).

---

## Step 2: Put Whispr on Both Real Phones (1 Minute, 100% Free, No Backend Setup)

1. **Host the folder free (30 seconds):**
   - Go to [app.netlify.com/drop](https://app.netlify.com/drop) and drag-and-drop this `whispr-app` folder (or upload to GitHub Pages / Cloudflare Pages / Vercel).
   - You immediately get a free `https://...` link!
2. **Member 1 opens the link on their phone:**
   - **Android (Chrome):** Tap **Install** (or menu `⋮` → **Add to Home screen / Install app**).
   - **iPhone (Safari):** Tap **Share** (`⬆`) → **Add to Home Screen** → **Add**.
   - Open **Whispr**, keep **Free Global (Zero setup)** selected, enter your name & Room Code, and tap **Enter Private Chat**.
   - Tap the top header → **Copy Invite Link** and send it to Member 2.
3. **Member 2 opens the Invite Link:**
   - Installs Whispr to their Home Screen, enters their name, and taps **Enter Private Chat**.
   - That's it! Both phones are privately connected worldwide, 100% free.

*(Optional: If you ever want your own dedicated database later, Whispr also supports pasting a free Firebase Realtime Database URL in Settings → Sync Service.)*
