# Discans

Discans is a free disk analyzer and uninstaller for PC gamers on Windows 10 and 11.

[https://onoz12.github.io/Discans/](https://onoz12.github.io/Discans/)

![Treemap](docs/assets/treemap.webp)

## Features

- **Disk Space Analysis:** Inspect drive and folder usage to spot large or space-heavy directories and files.
- **App & Game Uninstallation:** Manage installed games, components, and cleanup workflows.
- **Quarantine & Settings:** Control quarantine actions and configure application preferences.
- **Quick Links:** Open the project repository and support page directly from the header.

## Download & Installation

1. Go to the [Releases](https://github.com/Onoz12/Discans/releases) page.
2. Download the **Discans Setup** installer from the latest release.
3. Run the installer to set up Discans on Windows.

Installed Windows builds check GitHub Releases for updates 10 seconds after launch
and every six hours when automatic checks are enabled. Updates are downloaded only
after the user chooses **Download**, and installation only starts after the user
chooses **Restart and install now**. An active scan or migration prevents installation.

## Publishing a Release

1. Increase the application version with `npm version patch --no-git-tag-version`
   (or use `minor` / `major` as appropriate).
2. Build the installer and update metadata locally with `npm run dist:win`.
   This creates the Windows installer, `latest.yml`, and the installer `.blockmap`
   without uploading anything.
3. Set `GH_TOKEN` to a GitHub token that can create releases in `Onoz12/Discans`,
   then build and upload the release assets:

   ```powershell
   $env:GH_TOKEN = "<token>"
   npm run build
   npx electron-builder --win --publish always
   ```

4. In GitHub Releases, review the generated draft and publish it. Published releases
   are then available to the in-app updater.

The Windows installer is unsigned. Windows SmartScreen may show an unrecognized-app
warning; code signing is not configured by this project.

## Development

To run and build the project locally:

```bash
npm install
npm run build
npm run dist:win
npm run test:e2e
```

## Tech Stack

- Electron
- React & TypeScript
- Vite & Tailwind CSS
- electron-builder

## Links

- GitHub: https://github.com/Onoz12/Discans
- Support: https://www.buymeacoffee.com/Onoz12

`npm run test:e2e` builds Discans and runs the Electron end-to-end scenarios with
Playwright. The test runner creates a temporary `DISCANS_TEST_ROOT`; while it is
set, scans and cleanup actions are restricted to that folder and installed
application records come from a JSON fixture instead of the Windows registry.
