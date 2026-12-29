# ChaiCode Labs Desktop

A fast, lightweight, cross-platform desktop wrapper for **ChaiCode Labs** (`https://labs.chaicode.com/dashboard`) built with **Electron**, **TypeScript**, and **electron-builder**.

Supports both **Windows (`x64` `.exe` NSIS installer & portable)** and **macOS (universal Apple Silicon + Intel `.dmg` & `.zip`)**.

## Features

- **Locked Dashboard Entry Route:** Launches straight into `https://labs.chaicode.com/dashboard` with DNS/TLS socket pre-warming (`labs.chaicode.com`, `accounts.google.com`, `github.com`) and redirects the root marketing homepage (`/`) back to `/dashboard`.
- **Fast Startup:** Shows the main window immediately on `#09090B` with an inline splash loader while the dashboard loads in parallel, transitioning as soon as `dom-ready` fires.
- **Seamless Top Bar & 100% Clickable Header:**
  - **Windows & Linux:** Native `32px` dark overlay titlebar (`#09090B`) with a dedicated drag strip above the page (`html { padding-top: 32px }`), keeping all web header buttons clickable and clear of `— □ ×`.
  - **macOS:** `hiddenInset` traffic lights (`{ x: 14, y: 12 }`) with `84px` header clearance, native macOS application menu (`Cmd+C/V/Z`, `Cmd+[/]`, `Cmd+R`, `Ctrl+Cmd+F`, `Cmd+M/W`), two-finger trackpad swipe navigation, and standard Dock lifecycle.
- **Persistent Auth (`persist:chaicode-labs`):** Standard Chrome `User-Agent` and `Sec-CH-UA` headers, stealth preload patches, WebAuthn/passkey fallback (no dead-end Windows Security popups), and OAuth modal routing for Google, GitHub, and Email/OTP sign-in.
- **System Tray & Shortcuts:** Single-instance lock, tray menu with Quick Open / Dashboard / Reload / Always on Top / Quit, zoom shortcuts (`Ctrl/Cmd + +/-/0`), fullscreen (`F11` / `Ctrl+Cmd+F`), and offline recovery screen.

## Development

```bash
npm install
npm run typecheck
npm run dev
```

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Compile TypeScript, copy renderer assets, and launch Electron |
| `npm run typecheck` | Run strict TypeScript type checking (`tsc --noEmit`) |
| `npm run build` | Compile `src/` into `dist/` and copy `inject.css` / `inject.js` |
| `npm run dist:win` | Build Windows `x64` NSIS installer and portable `.exe` into `release/` |
| `npm run dist:mac` | Build macOS universal (`arm64` + `x64`) `.dmg` and `.zip` into `release/` |

## Packaging & CI Releases

The GitHub Actions workflow at [.github/workflows/build-release.yml](.github/workflows/build-release.yml) builds Windows `.exe` and universal macOS `.dmg` + `.zip` artifacts in parallel (`windows-latest` and `macos-latest`) with `CSC_IDENTITY_AUTO_DISCOVERY: false`.

Unsigned macOS builds are automatically ad-hoc signed in [scripts/after-pack.js](scripts/after-pack.js) using `codesign --force --deep --sign -` so they run smoothly on Apple Silicon after clearing quarantine:

```bash
xattr -cr "/Applications/ChaiCode Labs.app"
```
