# THEIA — Single-Mac Setup Guide (Zero Terminal Config Needed)

This guide gets THEIA running completely on a single Mac (M1–M4 or Intel) using your own OpenRouter key. You do **not** need to edit any config files by hand—just paste your key into THEIA's **PASTE RECEIVER** box and THEIA files everything away automatically.

---

## Step 1: Install 3 Free Apps (One-Time, ~5 Minutes)

1. **Docker Desktop for Mac:** Download from https://www.docker.com/products/docker-desktop/
   - Click the Apple menu (top-left) -> **About This Mac**: if it says **M1, M2, M3, or M4**, choose **Apple Silicon**; otherwise choose **Intel**.
   - Drag Docker to Applications, open it once, and leave it running (whale icon in the top menu bar).
2. **Node.js (LTS):** Download the green **LTS** macOS installer (`.pkg`) from https://nodejs.org/ and run it.
3. **Python 3.12:** Download the macOS installer (`.pkg`) from https://www.python.org/downloads/macos/ and run it.

---

## Step 2: Get Your OpenRouter AI Key (Required, ~2 Minutes)

OpenRouter powers THEIA's AI models (pay-as-you-go, no monthly subscription):

1. Go to https://openrouter.ai and sign in (Google sign-in works).
2. Open **Credits** and add **$5–$10**.
3. Open **Keys -> Create Key** and copy your key (starts with `sk-or-v1-...`).

> **Already included free (no keys needed):** Local voice (speaking + hearing) and web search work out of the box.

---

## Step 3: Run the Automatic Installer

1. Unzip `THEIA-Mac-Starter.zip`.
2. Make sure **Docker Desktop** is open.
3. **Right-click** (or Control-click) `setup-mac.command` -> **Open** -> **Open**. *(Right-clicking the first time bypasses Apple's unidentified-developer popup.)*
4. Wait ~2–4 minutes while it sets up local voice models, builds THEIA, and opens THEIA in your browser automatically.

---

## Step 4: Drop Your Key Straight Into `PASTE RECEIVER`

When THEIA opens:

1. Look for the **PASTE RECEIVER** panel on screen (or click the green **PASTE** button in the top-right bar).
2. Paste your OpenRouter key (`sk-or-v1-...`) into the box.
3. *(Optional)* On a second line, add `NAME=YourFirstName`.
4. Click **Send to THEIA**.

THEIA automatically verifies the key, writes it into the right config files, strips it out of chat history so it stays private, and greets you.

---

## Optional Keys You Can Paste Into `PASTE RECEIVER` Anytime Later

| What You Want | What to Paste in `PASTE RECEIVER` |
|---|---|
| **Your Name** | `NAME=Alex` |
| **GitHub** (optional) | Your `ghp_...` or `github_pat_...` token |
| **Google Calendar / Gmail** (optional) | Paste the JSON contents of your Google `credentials.json` |
| **Home Assistant** (optional) | `HA_URL=http://homeassistant.local:8123` and `HA_TOKEN=your_token` |
| **OpenAI / Brave** (optional) | `sk-proj-...` or `BSA...` |

---

## Everyday Use & 1-Click Updates

- **Start THEIA:** Double-click `start-theia.command`
- **Stop THEIA:** Double-click `stop-theia.command`
- **Update THEIA (1 Click):** When an update is available, an amber **UPDATE v...** button appears in the top bar—click it once and THEIA updates and reloads automatically without touching your API keys or Vault notes (or double-click `update-theia.command`).
