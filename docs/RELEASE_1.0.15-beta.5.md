# AgentsDock 1.0.15-beta.5

Choose **Dictate** in any chat, allow microphone access, and speak. Finish dictation to add the text to your draft. You can edit it before sending. The first use downloads a 32 MB Whisper model. Transcription runs on your device.

For two-way voice, update AgentsServer to the matching beta. In a supported native Codex chat, choose **Start voice conversation** to talk in that chat. A Google Gemini API connection with Live access offers **Start Gemini Live**, which starts a separate conversation. Live calls send audio to the selected provider. You can choose a voice before calling. During a call, you can mute the microphone, show captions or copy the transcript. The Codex voice selection applies to your account.

Windows installers are unsigned.

## Verification

[Build 1291](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53135287587) passed packaging checks on macOS, Windows x64, Linux x64 and Linux ARM64. The universal Mac app is signed and notarized. All four packages contain the same Whisper engine and dictation worker.

An offscreen Electron run used the signed Mac app’s code, the matching signed server and synthetic microphone audio. In a Claude chat, dictation inserted text and cancellation preserved the draft. A live Codex account delegated a spoken file request, and the prompt and reply survived a reload. The Gemini Live test used simulated Google responses and a local WebRTC connection. It exercised voice selection, captions, microphone release and call shutdown on chat changes. A live Google account and physical audio devices remain unverified.

The [macOS upgrade tests](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53137185625) covered beta 1.0.15-beta.4, stable 1.0.14 and the legacy updater. Recovery tests ran on macOS and [Linux](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53137188037). The [CLI tests](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53135332508) exercised the matched packages on macOS and Linux.

The update tests used idle providers and empty histories. They did not exercise upgrades during active work, interactive pairing, optional dependency choices, sign-out or reboot. Native Windows upgrades remain unverified.
