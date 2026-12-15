# webos-IPTV-player-native

Native LG webOS TV IPTV client built with **React Native 0.88.1** and `react-native-webos-core`. This repository follows the existing `native/` application in [`mccarthyah/webos-IPTV-player`](https://github.com/mccarthyah/webos-IPTV-player/tree/main/native); the native app is the repository root here.

## Current scope

- Dispatcharr API (JWT), Xtream Codes, and M3U playlist sources.
- AsyncStorage persistence for settings, API tokens, and favourites.
- Channel browsing with search, group filters, logos, and favourites, plus a split-screen video preview (select once to preview; select again or choose Full screen).
- Six-hour EPG timeline windows with date/time navigation across the loaded range, using the Dispatcharr EPG grid or XMLTV.
- Native stream playback with back, play/pause, channel zapping, and recoverable error UI.
- The Magic Remote cursor hides natively after three seconds without pointer activity during full-screen playback; movement reveals it again, and arrow keys continue to hide it immediately.
- Settings can be opened during startup/refresh; its confirmed reset action clears the saved service URL, credentials, and API token, and ignores any old sync result.
- Manual and interval-based refresh; EPG failures are non-fatal to channel browsing.
- Startup/refresh progress meter with stage-by-stage sync log (last 30 entries saved locally; credentials are redacted).
- Channels are playable as soon as the channel feed loads; playback starts without waiting for XMLTV guide sync, which continues in the background.
- Node-testable playlist, XMLTV/EPG, auth, settings, and URL logic under `src/lib/`.
- webOS native manifest, icons, and bundled licensing notices under `webos/`.

This is a functional first native client. The guide displays one six-hour timeline window at a time and can navigate through the provider's loaded EPG range; it does not render every day simultaneously or schedule recordings. Playback, remote focus behavior, and networking still require validation on physical TVs; provider codecs, authentication, and local-network policy can vary by webOS model.

## Requirements

Use Linux, macOS, or WSL (not native Windows PowerShell). Install a supported Node.js runtime and the webOS React Native toolchain dependencies from npm.

## Install, test, package

```sh
npm ci
npm test
npm run package
```

The package command builds the React Native bundle and webOS `.ipk` using `react-native-webos-core`; its output is `build/webos/com.local.webos-iptv-player.native_1.0.11_arm.ipk`. A prebuilt ARM package is checked into [`releases/`](releases/com.local.webos-iptv-player.native_1.0.11_arm.ipk), so you can download it directly from the repository without using GitHub Actions. Version 1.0.11 includes the rebuilt native runtime for the three-second Magic Remote cursor idle-hide. `npm run package` uses the checked-in `runtime/rnwebos-release`; set `RNW_RUNTIME_RELEASE` to override it. The source patch is in [`patches/react-native-webos-core/`](patches/react-native-webos-core/). The upstream scaffold targets ARM webOS TVs (its documented first test target is an LG C1-class device). Install with LG's `ares-install` tooling after registering the target TV.

## Configuration and data sources

On first launch choose a source and enter its connection details:

- **Dispatcharr API:** server URL and account credentials. Uses JWT login/refresh, channel/group/logo endpoints, the EPG grid, and the Dispatcharr stream proxy. An XMLTV-profile EPG fallback is available.
- **Xtream Codes:** server URL, username, and password; channels/categories come from `player_api.php`, guide data from `xmltv.php`, and streams use the provider's live endpoint.
- **M3U:** playlist URL and optional XMLTV URL; streams use the URLs in the playlist and EPG uses the URL advertised by the playlist when available.

Credentials and settings are kept on the device using AsyncStorage. Do not commit provider credentials or playlist URLs. AsyncStorage is device-local storage and is not an encrypted credential vault.

### One-time setup from an SSH shell

The app accepts an `iptvSetup` launch parameter. From an SSH shell on the TV, launch it with the source and credentials below; it saves them to AsyncStorage and starts the same initial channel/EPG sync as **Save & load channels**, without entering settings on the TV:

```sh
luna-send -n 1 -f luna://com.webos.applicationManager/launch '{"id":"com.local.webos-iptv-player.native","params":{"iptvSetup":{"playlistSource":"xtreme","serverUrl":"http://server:port","username":"YOUR_USER","password":"YOUR_PASSWORD"}}}'
```

Replace the sample server and credentials. Supported `playlistSource` values are `xtreme`, `api`, and `m3u`; for M3U provide `playlistUrl` instead of `serverUrl`/account credentials. This app will still open on the TV and show its sync status. Launch parameters contain the credentials, so do not post the full command or its logs publicly. This mechanism never writes provider credentials into the repository.

If the app is stuck refreshing and its Settings screen cannot be opened, version 1.0.7+ can clear the saved service setup and open Settings through SSH:

```sh
luna-send -n 1 -f luna://com.webos.applicationManager/launch '{"id":"com.local.webos-iptv-player.native","params":{"iptvReset":true}}'
```

This removes the saved server settings and API token but keeps favourites and sync history. An in-flight HTTP request may finish in the background, but its results are ignored.

## TV remote controls

- **Channels / guide:** arrows move focus, OK opens the focused channel, Back returns.
- **Player:** Back exits; Play/Pause toggles playback; Channel Up/Down zaps; arrows move between on-screen controls.

## Licensing

This app is MIT-licensed; see [`LICENSE`](LICENSE). The generated webOS app payload includes its own `webos/LICENSE`, a lockfile-wide dependency inventory in `webos/THIRD_PARTY_NOTICES.md`, and the corresponding third-party license texts in `webos/licenses/THIRD_PARTY_LICENSES.txt`. `npm run package` regenerates those files before packaging; run `npm run licenses` to refresh them independently after dependency changes.

The native client is based on the `native/` sources in `mccarthyah/webos-IPTV-player`; source and package license declarations are recorded with the dependency notices. This notice bundle is provided for attribution and license compliance; verify it when adding or changing dependencies.

## Project layout

- `src/App.js` — native settings, channel list, remote handling, and video player.
- `src/lib/` — portable data loading and playlist/EPG logic.
- `tests/` — Node.js tests for shared logic.
- `webos/` — `appinfo.json` and icon assets for the native webOS package.
- `index.js`, `babel.config.js`, `metro.config.js` — React Native entry and bundler configuration.
