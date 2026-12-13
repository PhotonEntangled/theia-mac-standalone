# Local voice

Jarvis hears and speaks on the user's computer. Only the thinking goes out, to
OpenAI through the account's metered relay. This is the only voice Jarvis ships
with. OpenAI Realtime is the one backup, used where the local voice cannot run
at all (an Intel Mac, a phone or projector browser, or an engine that failed to
start). No other voice service is called anywhere in the app.

On a first launch the engine fetches its models. Jarvis does not borrow the
backup voice while that happens: the core shows a set-up animation
(`app/components/VoiceSetup.tsx`) and he starts talking when it finishes. He
also waits for the intro line to end before greeting (`app/lib/introGate.ts`).

    microphone → helper: voice detector + speech-to-text → "heard" text
    "heard" text → /api/voice/chat (OpenAI, with Jarvis's tools) → sentences
    sentences → helper: Pocket TTS with the Jarvis voice → speakers

## Pieces

| File | Role |
|---|---|
| `scripts/local_voice.py` | The helper. Silero VAD, Whisper `base.en`, Pocket TTS. Loopback HTTP, per-launch secret. |
| `voice/jarvis_voice.safetensors` | The Jarvis voice, prepared once from the 30-second recording. Loaded with Pocket's public weights, so no gated download on a user's machine. |
| `voice/<persona>_voice.safetensors` | The Friday, Karen and Edith voices, made the same way in VoiceStudio (see below). A persona without a file speaks with the Jarvis voice. |
| `electron/local-voice.ts` | Starts the helper, restarts it if it crashes, tells the window where it is. |
| `app/lib/localVoice.ts` | The conversation: turns, interruptions, tool calling, playback. |
| `app/api/voice/chat/route.ts` | Streams the chat completion through the AI bridge. The model is fixed here. |
| `public/voice-tap.js` | Reads the microphone as 16 kHz audio for the helper. |
| `app/components/JarvisAssistant.tsx` | `start()` waits for the intro line, then `startLocal()` (which waits for the engine, showing set-up progress); `startBackup()` only if the engine cannot run. |
| `app/lib/localSpeech.ts` | One-off speech in the Jarvis voice (`/synth` on the helper): scripted lines and the Audio Lab. Falls back to OpenAI speech (`/api/tts`). |
| `app/components/VoiceSetup.tsx` | The set-up ring and readout on the core. |
| jarvis-web `app/api/desktop/voice/local/route.ts` | Checks voice minutes, returns the persona and a call id for the heartbeat. |

## How a voice file is made

Voice files are made in the VoiceStudio project (`Desktop/Projects/VoiceStudio/jarvis-voice-demo`),
which holds Pocket's voice-cloning weights in its own `models/` folder.

Pocket TTS is not trained on a voice. The cloning weights hear up to 30 seconds of the
speaker once, and what the model's six layers remember afterwards is saved: that is the
`.safetensors` voice file. The helper loads that file on top of the public weights, so
users never need the cloning weights.

    VoiceStudio/jarvis-voice-demo/voice/personas/<name>.wav  ->  voice/<name>_voice.safetensors

- Recordings: one speaker, no music, under 30 s ending on a pause, mono 24 kHz, at the
  loudness of the Jarvis recording (about -31.5 LUFS) so every persona is equally loud.
- Make them: double-click `Make Persona Voices.command` there (or
  `.venv/bin/python make_voices.py [name ...]`). Nothing is downloaded.
- Each voice is tested with the public weights, speaks a line into
  `voice/personas/samples/`, and is copied into this project's `voice/` folder.
- `electron-builder.yml` ships every `*_voice.safetensors`. Commit the new files with
  `git add voice/*_voice.safetensors`.

## Running it in development

    npm run dev             # installs the helper's Python packages by itself the first time

The first launch downloads the public Pocket weights (about 220 MB) and Whisper
into the app's data folder. If that takes longer than 20 seconds, that one
session uses the cloud voice; the next launch uses the local voice.

Until the website route is deployed, a development build uses a stand-in prompt
and does not bill voice minutes. A packaged build without the route uses the
cloud voice.

## When the cloud voice is used instead

- No helper for the platform, or its Python packages are missing.
- The helper's models are not loaded within 20 seconds of asking.
- The account server has no `/api/desktop/voice/local` route (packaged builds).
- The helper crashed three times in a row.
- A LAN browser (phone, projector): it has no helper to talk to.

## Turn-taking

- A 0.6 s pause ends the user's turn.
- Talking over Jarvis stops him. The history keeps only what he said aloud.
- If the user resumes before Jarvis has said or done anything, the two halves
  are joined into one message.
- While Jarvis is busy, it takes about 0.25 s of clear speech to interrupt.

## Not done yet

- Billing: each reply spends an AI-request credit as well as voice minutes.
- Speech-to-text is English only.
- Jarvis Speakers and "mute this computer" do not apply to the local voice yet. Both work
  on the hidden audio element, and the local voice must not be played through it: a
  live stream in an audio element is time-stretched (slow, then fast).
- The packaged helper (`npm run build:python`, PyInstaller folder build) and
  its code signing have not been built or tested on any platform.
- Intel Macs: PyTorch no longer ships for them, so they stay on the cloud voice.
