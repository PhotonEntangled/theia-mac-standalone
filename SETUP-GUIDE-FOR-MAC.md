# THEIA — Single-Mac Setup Guide (Zero-Docker v1.3.0)

This guide gets THEIA running completely on a single Mac (M1–M4 or Intel) using your own OpenRouter key. **Docker Desktop is no longer needed**, and you do **not** need to edit any config files by hand—just paste your key into THEIA's **PASTE RECEIVER** box and THEIA files everything away automatically.

> **Already installed v1.1.0 earlier?** You can simply open your existing THEIA and click the amber **UPDATE** button in the top bar, or run this new zero-Docker installer for a cleaner setup.

---

## Step 1: Install 2 Free Apps (One-Time, ~3 Minutes)

1. **Node.js (LTS, v22+):** Download the green **LTS** macOS installer (`.pkg`) from https://nodejs.org/ and run it.
2. **Python 3.12 (Optional for local voice):** Download the macOS installer (`.pkg`) from https://www.python.org/downloads/macos/ and run it.

---

## Step 2: Get Your OpenRouter AI Key (Required, ~2 Minutes)

OpenRouter powers THEIA's AI models (pay-as-you-go, no monthly subscription):

1. Go to https://openrouter.ai/keys and sign in (Google sign-in works).
2. Open **Credits** and add **$5–$10**.
3. Click **Create Key**, name it `THEIA`, and copy your key (starts with `sk-or-v1-...`).

> **Already included free (no keys needed):** Local voice (speaking + hearing) and web search work out of the box.

---

## Step 3: Run the Automatic Installer

1. If using `THEIA-Mac-Installer.zip`: unzip it, then **Right-click** (or Control-click) `Install-THEIA-Mac.command` -> **Open** -> **Open**.
2. If using the full `THEIA-Mac-Starter.zip`: unzip it, then **Right-click** `setup-mac.command` -> **Open** -> **Open**.
   *(Right-clicking the first time bypasses Apple's unidentified-developer popup.)*
3. Wait ~3–5 minutes while it sets up local voice models, builds the native Spine & HUD, and opens THEIA in your browser automatically.

---

## Step 4: Drop Your Key Straight Into `PASTE RECEIVER`

When THEIA opens:

1. Click the green **PASTE** button in the top bar (or use the **PASTE RECEIVER** panel on screen).
2. Paste your OpenRouter key (`sk-or-v1-...`) into the box.
3. *(Optional)* On a second line, add `NAME=Jared`.
4. Click **Send to THEIA**.

THEIA automatically verifies the key, writes it into the right config files, strips it out of chat history so it stays private, and greets you.

---

## Everyday Use & 1-Click Updates

- **Start THEIA:** Double-click `start-theia.command`
- **Stop THEIA:** Double-click `stop-theia.command`
- **Update THEIA (1 Click):** When an update is available, an amber **UPDATE v...** button appears in the top bar—click it once and THEIA updates and reloads automatically without touching your API keys or Vault notes (or double-click `update-theia.command`).
