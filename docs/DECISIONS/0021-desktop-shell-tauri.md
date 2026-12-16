# ADR 0021: Desktop apps are a small Tauri v2 window around the web app

- Status: Accepted
- Date: 2026-12-16

## Context

The owner asked to download bet-ai to the desktop, with the download depending on the system: a DMG on a Mac, an installer on Windows. The web app was already installable as a web app (manifest, no service worker), but there was no page that offered it and no file to download. There is no Apple Developer ID and no Windows code signing certificate in the repository, Rust is not installed on the development machine, and CLAUDE.md forbids Node server code. ADR 0013 fixes the stack (Python backend, Terraform, React web app).

## Decision

1. **A native window, not a second app.** `apps/desktop` is a Tauri v2 shell (Rust, MIT or Apache-2.0) that opens the deployed web app in its own window. Every page, rule and safety check stays in the web app and the API. The window has no server code, no bookmaker code and no secrets.
2. **One address, chosen at build time.** `apps/desktop/desktop.config.json` holds the app origin and the Cognito sign-in origins. `build.rs` reads it (or the CI variables `BETAI_APP_URL` and `BETAI_AUTH_ORIGINS`), refuses anything that is not a plain `https://` origin, and compiles it in.
3. **Navigation allowlist and no IPC.** The window shows only the app origin, the sign-in origins and its own bundled start page. Every other link opens in the system browser (`https`, `http`, `mailto`, `tel` only), and new-window requests do the same. No capability is granted (`"capabilities": []`, no `capabilities/` folder, `withGlobalTauri` off), so no page can call a Tauri command. The only thing the shell gives the page is a frozen flag, `window.__BETAI_DESKTOP__`, with the version and the app address.
4. **Builds in CI only.** `.github/workflows/desktop.yml` builds a universal DMG (Apple Silicon and Intel), a Windows setup exe and MSI, and a Linux AppImage (on Ubuntu 22.04 for an older glibc) and deb. Pull requests build; `main` and manual runs on `main` publish to the GitHub Release `desktop-latest`, replaced each time, with fixed file names, `SHA256SUMS` and `latest.json`. Actions are pinned by commit, the top-level permissions are empty and only the publish job may write.
5. **Signing is optional and stated honestly.** The workflow signs and notarizes only when the documented secrets exist (it checks that they are set and never prints them). Without them the macOS app gets an ad-hoc signature and the Get the app page shows the first-open steps (macOS: Privacy & Security, Open Anyway; Windows SmartScreen: More info, Run anyway).
6. **Get the app page in the web app.** `/get-app` picks one primary download from `navigator.userAgentData.platform` or the user agent (an iPad that says Macintosh is caught by its touch points), lists every other system, shows Add to Home Screen steps on phones and tablets (no store app), and offers the browser's own install (`beforeinstallprompt` in Chrome and Edge, Add to Dock in Safari). It reads which files exist from the GitHub releases API, because the download links send no CORS header and a browser cannot read `latest.json` itself. A missing file shows "Coming soon" with no link; when GitHub cannot be reached the buttons open the release page. The CSP `connect-src` adds `https://api.github.com` for this.

## Alternatives

- **Electron.** A full Chromium in every download (about 100 MB or more) and a Node runtime in the app. Rejected: larger, and closer to the Node code CLAUDE.md keeps out.
- **Only the installable web app.** Already there and kept, but it is not a file to download, Firefox cannot install it, and the owner asked for a DMG.
- **Bundling the web app into the shell.** Would need the API and Cognito to accept a `tauri://` origin and would ship a copy of the web app that goes out of date. Rejected: the remote origin with an allowlist keeps one source of truth.
- **Store apps (App Store, Microsoft Store, Play, TestFlight).** Need developer accounts, review and fees. Not now; phones use Add to Home Screen.

## Consequences

- Downloads have stable links: `https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/<file>`.
- Until signing secrets exist, macOS and Windows warn on first open, and some managed computers block unsigned apps outright.
- The desktop app is exactly as safe as the web origin it loads. The allowlist and the empty capability set limit what a compromised or redirected page could do.
- There is no auto-update yet; a new version is a new download. The Tauri updater plugin can be added later with a signed update feed.
- Federated sign-in providers (for example Google) refuse embedded web views if they are ever added to Cognito; that would need the system browser for sign-in.
- Each visit to Get the app sends the visitor's IP address to `api.github.com` (answers are cached in the tab for 10 minutes; GitHub allows 60 unauthenticated requests an hour per address).
- `Cargo.lock` is committed after the first local build; until then CI resolves the newest compatible crates.
