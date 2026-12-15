<div align="center">
  <img src="public/icon.png" alt="GitShelf" width="88" height="88" />
  <h1>GitShelf</h1>
  <p><strong>Fast, offline-first desktop app to inspect Git status, unpushed commits, and side-by-side diffs across all your project folders.</strong></p>

  <p>
    <a href="https://github.com/yardeff/GitShelf/releases/latest"><img src="https://img.shields.io/github/v/release/yardeff/GitShelf?style=flat&label=release&labelColor=111114&color=27272a" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20x64%20%7C%20ARM64-27272a?style=flat&labelColor=111114" alt="Platform" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-27272a?style=flat&labelColor=111114" alt="License" /></a>
    <a href="https://t.me/yardev_code"><img src="https://img.shields.io/badge/Telegram-%40yardev__code-27272a?style=flat&labelColor=111114&logo=telegram&logoColor=26A5E4" alt="Telegram @yardev_code" /></a>
  </p>
</div>

## Screenshots

<table>
  <tr>
    <td align="center">
      <img src="docs/screenshot-main.jpg" alt="GitShelf main view" width="440" />
      <br />
      <sub>Workspace tree, nested repos & status badges</sub>
    </td>
    <td align="center">
      <img src="docs/screenshot-diff.jpg" alt="GitShelf split diff viewer" width="440" />
      <br />
      <sub>Unpushed commits, uncommitted files & split diff</sub>
    </td>
  </tr>
</table>

## Why GitShelf?

If you keep dozens of repositories in one workspace — including monorepos or nested repos (*git-in-git*) — checking where you forgot to `git commit` or `git push` shouldn't take 20 terminal tabs or trigger SSH agent prompts (such as **Bitwarden**) on every folder.

**GitShelf** inspects everything strictly locally using `git status`, `git log`, and `git remote` in parallel, giving you an instant overview with **zero network calls** and **zero SSH prompts**.

## Features

- **All folders & nested Git (*git-in-git*)** — lists every top-level folder in your workspace and lets you expand folders containing nested repositories.
- **Clear status badges** — `Synced`, `Push +N`, `Uncommitted (N)`, `Local only`, `Behind -N`, `Empty repo`, `Git inside (N)`, and `No Git`.
- **GitHub-style Split Diff** — click any `Push` or `Uncommitted` badge to inspect unpushed commits and uncommitted files with a clean side-by-side diff viewer.
- **Quick branch switching** — click any branch pill (`main ▾`) to switch local branches on the spot, with recently used branches remembered.
- **Quick actions** — double-click a folder to open it in Explorer, or right-click for **Open in Explorer**, **Open in Terminal**, **Open on GitHub**, and **Copy path**.
- **Live auto-refresh** — automatically refreshes when the window is focused or visible, and pauses when minimized.

## Download

Grab the latest Windows installer (`x64` or `ARM64` `.exe`) from the [Releases](https://github.com/yardeff/GitShelf/releases/latest) page.

## Development

Requirements: [Node.js](https://nodejs.org/), [Rust](https://www.rust-lang.org/), and [Git](https://git-scm.com/).

```bash
npm install
npm run tauri dev
```

### Build installer

```bash
npm run tauri build
```

## Author

Built by **yardev** — more projects and dev notes on [Telegram](https://t.me/yardev_code).

## License

[MIT](LICENSE) © 2026 yardev
