# Edgeline desktop (working name bet-ai) (apps/desktop)

A small native window for macOS, Windows and Linux that opens the Edgeline web app. Built with [Tauri v2](https://v2.tauri.app) (Rust, MIT or Apache-2.0). It is a window around the same web app, not a second app: every page, rule and safety check is the web app's own (ADR 0021).

## What it does

- Opens the web app address from `desktop.config.json` (`appUrl`). That file is the only place the address is written. CI can override it with the repository variables `BETAI_APP_URL` and `BETAI_AUTH_ORIGINS`. `src-tauri/build.rs` reads it at build time and refuses anything that is not a plain `https://` origin.
- Starts on a tiny bundled page (`offline/`) that checks the connection and then opens the app. Without a connection it says so, with Try again.
- Lets the window show only the app origin and the Cognito sign-in origins (`authOrigins`). Every other link opens in the normal browser (`https`, `http`, `mailto` and `tel` only; anything else is dropped). Links that ask for a new window do the same.
- Remembers the window size and position (`tauri-plugin-window-state`).
- Native menus: the app menu on macOS (or File elsewhere), Edit (copy and paste), View (Reload, Go to Home, Full screen), Window and Help (bet-ai Help, Open bet-ai in your browser).
- Sets a read-only flag, `window.__BETAI_DESKTOP__` (`version` and `appUrl`), so the Get the app page can say "You are already using the app".

## What it does not do

- No server code, no bookmaker calls, no secrets, no stored passwords. Sign-in is the web app's Cognito sign-in.
- The web page gets no access to the computer: `tauri.conf.json` lists no capabilities (`"capabilities": []`) and there is no `capabilities/` folder, so no Tauri command can be called from any page, local or remote. `withGlobalTauri` is off.
- No auto-update yet. A new version is a new download from the Get the app page.

## Downloads

`.github/workflows/desktop.yml` builds on every push to `main` that touches this folder, the brand icons or the workflow, and when started by hand. Pull requests build only. On `main` it publishes to the GitHub Release `desktop-latest`, replaced each time, so the links never change:

| System | File |
|---|---|
| macOS (Apple Silicon and Intel) | `bet-ai-mac-universal.dmg` |
| Windows (installer) | `bet-ai-windows-x64-setup.exe` |
| Windows (MSI, for managed computers) | `bet-ai-windows-x64.msi` |
| Linux (any distribution) | `bet-ai-linux-x86_64.AppImage` |
| Debian and Ubuntu | `bet-ai-linux-amd64.deb` |

`https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/<file>`. The release also has `SHA256SUMS` and `latest.json` (version, commit, and for each file its size, sha256 and whether it is signed). The web app's Get the app page reads the release's file list from the GitHub API (the download links send no CORS header, so a browser cannot read `latest.json` itself) and shows "Coming soon" for any file that is not there.

## Signing

The repository has no Apple Developer ID and no Windows code signing certificate, so the apps are **not signed** today. macOS builds use an ad-hoc signature (`signingIdentity: "-"`), which Apple Silicon needs to run the app at all. The first open needs one extra step, which the Get the app page explains:

- macOS: open the app once (macOS blocks it), then System Settings, Privacy & Security, Open Anyway, then Open Anyway again and confirm with your password or Touch ID.
- Windows SmartScreen: More info, then Run anyway.

Signing turns on by itself when these repository secrets exist (the workflow only checks that they are set):

| Secret | Use |
|---|---|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` | Developer ID Application certificate (base64 .p12) |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8` | Notarization with an App Store Connect API key (preferred) |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Notarization with an Apple ID and app-specific password (fallback) |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | Code signing certificate (base64 .pfx) |

Pull requests always build unsigned and never receive these secrets, because a pull request build runs code from its own branch (`build.rs`, npm packages). When adding them, prefer a GitHub environment (for example `desktop-signing`) with required reviewers and a "main only" branch rule over plain repository secrets, then add `environment: desktop-signing` to the build job. The workflow does not name an environment today, because referencing one would create it without protection.

## Local commands

Rust is needed for a build (`rustup`, then on Linux the WebKitGTK packages listed in the workflow).

```
cd apps/desktop
npm ci                      the Tauri command line tool
npm run dev                 open the window against the configured address
npm run build               build for this computer
npm run icons               regenerate src-tauri/icons from apps/web/brand/app-icon.svg
cd src-tauri && cargo test  navigation allowlist tests
```

`Cargo.lock` is not committed yet, because no build has run here. The Linux CI job uploads the one it resolved as the artifact `cargo-lock`: review it and commit it to `src-tauri/Cargo.lock`. From then on every build and test uses exactly those versions (`--locked`), so a new upstream release never reaches a download without a reviewed change.

## Updates

The app has no self-updater. When the web app runs inside an installed app that is older than the newest release, the Get the app page and a quiet line on Home say that a new version is available, with a link to download it. Web changes arrive by themselves; only fixes to the app window itself need a new download.

## Manual check after a release

1. Sign in works, and Sign out returns to the sign-in screen.
2. A link to an outside site (for example a support line in Help) opens in the normal browser.
3. Quit and reopen: the window comes back at the same size and place.
4. With Wi-Fi off, the app says it is offline and Try again works once it is back.
5. The unsigned first-open steps above work as written.
