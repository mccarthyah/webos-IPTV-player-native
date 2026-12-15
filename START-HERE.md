# Native app handoff

This repository is the standalone React Native webOS IPTV client based on the `native/` app in `mccarthyah/webos-IPTV-player`. The repository root is the app root.

## Framework / build

- React Native 0.88.1 with `react-native-webos-core` 0.2.1.
- Native webOS metadata and assets: `webos/` (`type: native`).
- Entry point: `index.js` -> `src/App.js`.
- Install dependencies: `npm ci`.
- Tests: `npm test`.
- Generate bundled licenses: `npm run licenses`.
- Package: `npm run package` (Linux/macOS/WSL). The prepackage hook refreshes notices and builds the ARM `.ipk`; the checked-in build is `releases/com.local.webos-iptv-player.native_1.0.11_arm.ipk`.
- SSH bootstrap: pass an `iptvSetup` object in webOS launch parameters to save settings and start the first sync without filling the TV form; pass `iptvReset: true` (v1.0.7+) to clear service settings and open Settings when the UI is stuck; see README.

## Current features

- Dispatcharr API/JWT, Xtream Codes, and M3U sources.
- Settings and token persistence, channel/group/logo loading, search, favourites, and refresh.
- Split channel browser / live-preview layout; selecting a channel previews it, selecting again opens full screen.
- XMLTV EPG for Xtream/M3U; Dispatcharr EPG grid or XMLTV profile. Guide shows six-hour timeline windows with navigation through the loaded range.
- Native video playback, remote play/pause/back, and channel up/down switching.
- Native Magic Remote cursor idle-hide after three seconds during full-screen playback.
- EPG errors do not block channel browsing; stream errors have retry feedback.
- Sync screen shows stage-based progress and keeps the last 30 credential-redacted sync events locally.

## Remaining validation

The native guide is not yet a full timeline. Build success and mocked API tests do not replace TV verification. Validate setup, focus movement, local network access, JWT refresh, actual stream codecs, and the Back/Channel/Play remote keys on the target webOS models. Provider behavior may vary.

Keep IPTV credentials out of source control. License notices are generated from `package-lock.json` and embedded in the IPK; regenerate them whenever dependencies change.
