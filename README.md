# GitShelf

A fast, local-first desktop app for viewing the Git status of all project folders in one place — including nested repositories (*git-in-git*).

## Features

- **Zero network / zero SSH prompts** — inspects repositories strictly locally (`git status`, `git log`, `git remote`), so SSH agents like Bitwarden are never triggered.
- **Folder & nested repo tree** — lists every top-level directory and lets you expand folders that contain nested Git repositories.
- **Clear status badges** — see at a glance which projects are synced, waiting for `git push`, have uncommitted changes, or have no Git at all. Click any pending status to inspect the exact commits, files, and their diffs.
- **Live auto-refresh** — automatically refreshes when the window is focused or visible, and pauses when minimized.
- **Quick actions** — double-click to open in Explorer, or right-click to open in Explorer, Terminal, GitHub (supports both SSH and HTTPS remotes), or copy the path.

## Development

```bash
npm install
npm run tauri dev
```

### Build

```bash
npm run tauri build
```

## License

[MIT](LICENSE) © 2026 yardev
