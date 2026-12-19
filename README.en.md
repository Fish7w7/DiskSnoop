# DiskSnoop

[🇧🇷 Português (BR)](README.md) | [🇺🇸 English](README.en.md)

DiskSnoop is a Windows app for anyone who wants to see what's taking up space on an SSD or hard drive. It helps you find large files and folders and review possible cleanup items before you decide what to remove.

[Download](#download-and-installation) · [Getting started](#getting-started) · [Features](#features) · [Safety](#safety) · [Shortcuts](#keyboard-shortcuts) · [Updates](#updates) · [Limitations](#known-limitations) · [Development](#development) · [Contributing](#contributing)

## 15-second demo

[![Animated DiskSnoop 1.13 preview showing the Large Folders view](docs/media/disksnoop-1.13-preview.webp)](docs/media/disksnoop-1.13.mp4)

**[▶ Watch the full HD demo (MP4)](docs/media/disksnoop-1.13.mp4)**

The demo shows the folder tree in **Large Folders** and how to browse a folder's contents.

## Download and installation

Requires Windows 10 or later (x64).

Open the [latest release](https://github.com/Fish7w7/DiskSnoop/releases/latest) and look under **Assets** for the Windows executables. Previous versions are available on [GitHub Releases](https://github.com/Fish7w7/DiskSnoop/releases).

* **Setup** — recommended for most users. Download and run `DiskSnoop-Setup-…-x64.exe`. It installs DiskSnoop for your Windows account and creates desktop and Start menu shortcuts.
* **Portable** — download and run `DiskSnoop-Portable-…-x64.exe` directly. No installation is required.

> [!NOTE]
> The executables are unsigned. Windows may show an unknown app or publisher warning when you open either build. Check that the file came from the official DiskSnoop GitHub Releases page and compare its SHA-256 with the release's `SHA256SUMS.txt`. The planned signing process is described (in Portuguese) in [docs/ASSINATURA-DIGITAL.md](docs/ASSINATURA-DIGITAL.md).

## Getting started

### How to use DiskSnoop

> [!IMPORTANT]
> Scanning never deletes files automatically. A listed item may still be needed by Windows, an application, or a project. Check its path and why it was flagged before moving it.

1. **Open DiskSnoop.** Download and run Setup or Portable using the [installation instructions](#download-and-installation).
2. **Choose your language.** Use the globe selector in the top-right corner of the welcome screen to choose **Português (BR)** or **English** before your first scan.
3. **Choose what to scan.** On the welcome screen, click **Start analysis** (**Começar análise** in Portuguese). From **Overview**, use **New scan** or `Ctrl+N` to return to drive selection. To limit your next scan to specific folders, open **Settings → Scan scope** before returning to drive selection and use **Add folder** under **Included folders**. When folders are included, at least one of them must be on the selected drive.
4. **Start the scan.** On **Choose a drive**, click **Analyze C:** or the corresponding button for your drive. Watch the counters and estimated time remaining. Use **Pause**, **Resume**, or **Cancel** as needed.
5. **Read the results.** In **Overview**, check the scan duration, file count, and estimated space available for review. **Inaccessible items** shows paths the scan skipped and the reasons Windows reported. **Retry as administrator** requests Windows UAC approval for an optional read-only recheck.
6. **Find the largest items.** In **Large Folders**, use the arrows to expand the tree and select a row for details. Click **View contents** to browse subfolders. In **Large Files**, select a file to see its size and path.
7. **Review candidates and duplicates.** In **Candidates** and **App Leftovers**, review the path and the reason each item was flagged. In **Duplicates**, compare the listed copies and decide which path to keep. **Hash confirmed** indicates identical content among the verified copies. **Possible duplicate** indicates a match by name and size.
8. **Move reviewed items to quarantine.** Use **Move to quarantine** when it appears in the details panel. In **Candidates**, you can also select several eligible items and click **Move selected**. Use a quarantine folder on the same drive when moving folders.
9. **Restore an item if needed.** Open **Quarantine → Active**, select the item, and click **Restore**. DiskSnoop uses the recorded original path and stops if an item already exists there.
10. **Confirm permanent deletion.** In **Quarantine → Active**, verify the original path, click **Delete permanently**, type the word shown in the prompt, and confirm again in the native Windows dialog. DiskSnoop cannot recover items after deletion.

## What's new in 1.16.0

Performance & Native Engine Update: faster scans, with the same cleanup rules and the same quarantine.

* Scans use a read-only **native engine** written in Rust on NTFS drives. In our measurements it was 1.7 to 7.6 times faster than the previous engine, with identical reports ([measurements, in Portuguese](docs/benchmarks/2026-12-18-motor-nativo.md)). It uses slightly more memory.
* If the native engine can't be used or fails, the scan runs from the beginning with the compatibility engine. You can choose the engine in **Settings → Analysis**.
* The report shows the **space used on disk**, which accounts for compression, sparse files, and cloud-only files.
* The app opens faster, and the progress screen uses less CPU and GPU.

Technical details (in Portuguese): [docs/MOTOR-NATIVO.md](docs/MOTOR-NATIVO.md).

## What's new in 1.15.0

Foundation Update: safer data and more accurate measurements, with no new cleanup features and no visual changes.

* Settings, history, scan reports, and quarantine are written atomically. A power loss during a write leaves either the previous version or the new one, never a half-written file.
* Each scan report is stored in its own compressed file. History opens by reading only the index, even with many large reports.
* Hard links no longer inflate the scan total. The report also shows **unique bytes** and the bytes counted more than once, which aren't reclaimable space.
* In English, file names, folder names, and paths are no longer translated by mistake. Numbers and dates follow the selected language.
* Settings, History, and Updates update only what changes on screen, keeping focus and scroll position.
* 1.15.0 reads data from versions 1.10.0 through 1.14.1, and going back to 1.14.1 is still safe (see [Local data and audit log](#local-data-and-audit-log)).

Technical details (in Portuguese): [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## What's new in 1.14.1

A security and stability release with no new features.

* Cloud-synced folders (OneDrive, Dropbox, Google Drive, and others) are protected, because moving an item out of one to the quarantine would also delete it from the cloud. When DiskSnoop can't confirm which folders are synced, moving to the quarantine and hash verification of duplicates are blocked. A notice explains why and offers **Retry detection** without restarting the app.
* Updates downloaded by the app are checked against the release's `SHA256SUMS.txt` before they are saved and again before they are opened.
* A restore, a move between drives, or a permanent deletion that was interrupted (by a power loss, for example) is recognized on the next start. DiskSnoop completes it when it can prove the file is the same one; otherwise, the item stays blocked for review.
* Only one DiskSnoop window stays open: launching the app again brings the existing window to the front.
* **Open** on a file shows it in File Explorer instead of running it.

## What's new in 1.14.0

* Choose the language from the welcome screen or Settings. DiskSnoop uses a supported system language on first launch and remembers your choice.
* Contextual detection explains why an item appeared, where the evidence was found, and what moving it might affect.
* Quarantine revalidates items before moving them, checks the destination on restore, and asks for native confirmation before permanent deletion. The simulation and History distinguish estimated sizes from measured free-space changes.

## Features

* **Disk space analysis.** A separate process scans the chosen drive and reports progress, duration, file counts, and paths it couldn't access. You can pause or cancel the scan.
* **Large folders and files.** See where space is used, expand the folder tree, and browse contents. Details for **Large Folders**, **Large Files**, **Candidates**, **Duplicates**, and **App Leftovers** open over the current list.
* **Cleanup candidates.** Review project dependencies, build outputs, caches, old downloads and possible installers with evidence specific to each finding.
* **Duplicate detection.** DiskSnoop groups files by name and size. When hash verification is enabled, it uses SHA-256 to compare files it can read.
* **App leftovers.** DiskSnoop checks common Windows locations and considers installed apps when flagging possible leftovers.
* **Quarantine and restoration.** Move eligible items out of their original locations, restore them when needed, or explicitly confirm permanent deletion.
* **Scan history.** Reopen available saved results and track space identified for review and space freed over time. DiskSnoop also records file actions.
* **Drive health.** **Overview** displays health reported for the physical drive through Windows Storage cmdlets. Missing data appears as unavailable.
* **Customization and languages.** Choose from Light, Dark, Paper, Graphite, and System themes, and set a preset or custom accent color independently. Adjust size thresholds, detectors, included and ignored folders, and the quarantine location. The interface supports Brazilian Portuguese and English. Without a saved preference, DiskSnoop uses the primary system language when supported and falls back to English. Switch using the welcome screen selector or **Settings → Appearance → Interface language**. The change takes effect immediately and is saved for future sessions. Only the interface is translated: file and folder names, paths, drive labels, app names and system messages are shown exactly as they are on disk, even when they match interface text (a folder named "Histórico" stays "Histórico" in English).
* **Item details.** Copy a summary with the path, size, date, category, and detection reason where available, or copy just the path. You can also verify digital signatures for supported executables and libraries.
* **Built-in update checks.** Check GitHub Releases from the app and read available release notes before updating.

## How cleanup candidates are classified

DiskSnoop combines path and directory structure with file type and evidence of a project or installation. A `dist` or `build` directory in a legitimate project still calls for review. A manifest within `node_modules` belongs to an installed dependency context. A project lockfile cannot guarantee that private or local dependencies, workspaces, or patches can be reproduced. DiskSnoop protects internal dependencies, runtimes, virtual environments, extensions, installations, and distributions managed by npm, npx, Corepack, pnpm, Yarn, or Bun. Folders containing protected components are blocked from moving as a whole.

| Risk | How to interpret it |
| --- | --- |
| Low risk | Evidence suggests the content can be recreated. Review it before moving. |
| Review recommended | Confirm the purpose, likely impact, and how to recover it. |
| High risk | The purpose or recovery options are uncertain. Review the item manually. |
| Protected | The item shows signs of active dependencies or protected content, or could not be fully verified. Moving it is blocked. |

Category, risk, and detection confidence are separate. Details and AI exports identify where evidence was observed. For example, `History` and `Preferences` in a neighboring profile help identify a Chromium cache. Verified conventional caches may be marked low risk with advice to close the app first. Shader caches, offline data, runtime downloads, and media caches call for caution. Entire profiles with persistent data are protected.

The checks recognize `Cache_Data` with the expected journal and snapshot in `No_Vary_Search`, and `Code Cache` structures in Chromium, Electron, CEF, and WebView2 profiles. Additional content with an unverified purpose calls for review. `Shared Dictionary/cache` is protected because it belongs to the same store as the metadata database in the parent directory. Use the browser's controls to clear these data.

Cleanup totals distinguish logical candidate size, potentially recoverable size, and the selection for quarantine. Equivalent paths and overlapping folders count once. Moving within the same volume keeps the files on that drive. History separates logical size deleted from changes measured in free space, which can also reflect other disk activity. The scanner does not follow symbolic links or junctions. Files with multiple hard links are excluded from eligible estimates. Compression and allocation can affect physical space recovered.

**Hard link measurement (from 1.15).** The same file can appear under several paths (hard links, common in `C:\Windows\WinSxS`). The scan report shows three figures: the **logical size** (the sum of every path, as before), the **unique bytes** (each file once), and the bytes **counted more than once**. The last ones **are not space that can be freed**: deleting one of the paths frees nothing while another remains. Allocated disk space isn't measured (it's left to the native engine). Files are identified by volume and file number, with full precision, only on NTFS volumes; on other file systems, or when identification fails, each path counts on its own. If identification is incomplete, the figure shows as **Unique bytes (partial)**, with how many paths were counted without identification, because it may be above the real one. In folders, the bytes of a file with several paths go to the **smallest path** (alphabetical order, case-insensitive; on a tie, by the path as written) within what was scanned; the other folders show the logical size as usual, and the unique size is kept in the report. Reports made before 1.15 keep their figures (measurement v1), and the scan comparison says when the methods differ. The measurement changes no protection: files with more than one hard link are still blocked from moving.

The optional AI review export includes contextual evidence, risk, confidence, and impact when available. You can import recommendations for known report IDs using `ID | APAGAR`, `ID | MANTER`, or `ID | REVISAR`. Each scan issues its own IDs, and contradictory recommendations for the same ID are ignored. Imports help filter or select eligible items. Moving files still requires user action and a fresh protection check. DiskSnoop does not require an external AI service.

## Safety

* Sensitive Windows paths may appear in disk usage results. DiskSnoop generally excludes them from cleanup candidates and blocks protected paths from cleanup actions.
* Scans leave discovered files in place. Moving an item to quarantine requires your action, and DiskSnoop keeps the original path for restoration.
* Before moving, DiskSnoop checks the current report, the on-disk identity, and protections on the path and its descendants. A folder containing protected items, links, or unverifiable content is blocked from moving as a whole. Restoration checks the destination and preserves items already there.
* Permanent deletion requires typed confirmation in the app and confirmation in a native Windows dialog. Recovered items with an unverified origin remain available for manual review. DiskSnoop may offer a Windows restore point before actions such as batch moves or permanent deletion when the feature is available.
* DiskSnoop blocks folder moves to quarantine on another drive. It can copy regular files between drives and verify the copy before removing the source.
* DiskSnoop records the original path before moving an item. Interrupted moves whose outcome is uncertain are marked **Pending move** for review. A restore may require temporary disk space when it cannot use a hard link. Concurrent external changes can interrupt an operation, including a directory deletion already in progress.
* DiskSnoop waits until scans and quarantine operations finish before applying updates. Normal updates preserve settings, history, and quarantine.
* Items in cloud-synced folders are never moved to the quarantine or read in full (hash or digital signature). Moving the item would delete it from the cloud, and reading a cloud-only file would download it. If detection of these folders is unavailable, the protection applies to the whole drive and cannot be turned off.
* The window only shows the app's own screens. External navigation, new windows, browser permissions, and scripts from outside the package are blocked, and every request to the main process is validated.
* Interrupted restores and deletions are completed automatically only when DiskSnoop proves the file is the same one that went to the quarantine. Nothing is overwritten, and no copy is removed without that check.

### Local data and audit log

Data is stored in `%APPDATA%\DiskSnoop` (or the folder given with `--user-data-dir`).

* **Writes:** each file (`settings.json`, `quarantine.json`, `history.json`, `scan-snapshots.json`, and the state files) is written to a temporary file, flushed to disk with `fsync`, and only then replaces the previous one. Before the replacement, the previous valid version is kept as `<file>.bak`, **including the quarantine's** (only `window-state.json` has no copy). A crash leaves the old content or the new one, never half of it. `fsync` reduces but doesn't remove the risk of loss on power failure, because disks and controllers can acknowledge writes they haven't stored yet.
* **Unreadable file:** a copy goes to `Recovery\`. History, snapshots, settings, and update state are **restored automatically** from `.bak`. The quarantine **has a backup but is never restored automatically**: the `.bak` may lack the latest move and would lead to restoring or deleting with outdated information. The quarantine list and its operations are blocked with a notice instead, and `quarantine.json`, `quarantine.json.bak`, and the copy in `Recovery\` are kept for manual review.
* **Temporary files:** at startup, only files with the exact names DiskSnoop uses are checked. Those no longer needed are removed; ambiguous ones are moved to `Recovery\` and recorded in the log. Other `.tmp` files aren't touched.
* **Quarantine records (format 2, from 1.15):** each record stores its state as a language-independent code (`state`), plus the Portuguese `status` that earlier versions read. Before the first write in the new format, an intact copy of the previous file is kept in `Recovery\quarantine.json.pre-v2-<hash>`. Unknown fields are kept, and no record is dropped, not even invalid ones.
* **Going back to 1.14.1 and returning:** 1.14.1 reads format 2 and moves, restores, and deletes as usual. Back in 1.15, each change the older version made is accepted only after it's checked against the disk. A record that can't be proven (unknown status, an impossible change, or the disk contradicting the record) shows as **Needs review**: files and record stay as they are, and restoring or permanently deleting is blocked until the disk confirms the state. These records stay under **Active** and aren't removed by clearing closed records.
* **Scan reports (from 1.15):** each report is kept in its own compressed file, `scans\<id>.json.gz`, and `scans\index.json` lists what exists. Opening a report reads only its file. The 20 most recent are kept, as before. On the first start, the reports in `scan-snapshots.json` are copied to `scans\`; the old file isn't changed or deleted, and new reports are written only to `scans\`. A damaged report doesn't block the others: it shows as unavailable and is kept (a copy goes to `scans\Recovery\`).
* **Reports when going back to 1.14.1:** 1.14.1 still opens the reports made before 1.15; the ones created by 1.15 show in the history as a missing snapshot, but they aren't lost. Scans made in 1.14.1 are copied once when you return to 1.15. 1.15 never changes `scan-snapshots.json`, except on **Clear history**: then it deletes `scans\` and empties `scan-snapshots.json` (as 1.14.1 does). What was cleared or dropped by retention is recorded in `scans\removed.json`, apart from the index, and isn't imported again. If 1.14.1 holds another report with the same id, the stored report still opens, but it isn't used to check items before moving them to quarantine. A **Clear history** done in 1.14.1 doesn't reach `scans\`: those reports stop showing in the history, but the files stay until retention or a clear done in 1.15 removes them.
* **Audit log (`audit-log.jsonl`):** records quarantine actions, recoveries, and restore points. Each file holds up to 5 MB. Past that, the current file becomes `audit-log.1.jsonl`, older ones move up to `audit-log.4.jsonl`, and the oldest is deleted: at most 5 files (about 25 MB), including the active one. An entry counts as written only after `fsync`. On a crash, the last entry can be lost or left incomplete; earlier entries remain readable.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | Open drive selection for a new scan from the main view. |
| `/` | Focus the current tab's search field, if it has one. |
| `Esc` | Close the details panel or leave the active text field. |
| `↑` / `↓` | Move through the visible items. |
| `C` | Copy the selected item's path. |

While a text field has focus, `Ctrl+N` stays available and `Esc` leaves the field. The other shortcuts in the table are inactive.

## Updates

Open **Updates → Check now** to look for new versions and read available release notes. You can also enable update checks on startup.

* **Setup** — DiskSnoop can download the update automatically if that option is enabled. Confirm **Restart to update** in the app to apply it.
* **Portable** — DiskSnoop can download the new executable. Close the old copy and run the new file manually. You can also download it from [GitHub Releases](https://github.com/Fish7w7/DiskSnoop/releases).

The portable build checks the downloaded executable's size and SHA-256 against the `SHA256SUMS.txt` published with the release before saving it, and computes the SHA-256 again before opening it. A file that doesn't match is discarded. Setup relies on the SHA-512 in `latest.yml`, which `electron-updater` verifies. These checks confirm the file is the one published in the release, not who published it.

## Known limitations

* Locked files and paths without read permission may be skipped. An administrator recheck is read-only and requires UAC approval. The number of inaccessible items is exact, but the list keeps only the first 500 paths, and the recheck covers only those.
* Symbolic links and junctions aren't followed. A **volume mounted inside a folder** isn't read by the native engine and is listed under **Inaccessible items**. To scan it, use its drive letter or the **Compatibility** engine.
* Folders whose contents are **cloud-only** aren't opened, to avoid a download, and are also listed under **Inaccessible items**. Cloud-only files count in the logical size but take up zero space on disk.
* Only the native engine measures the **space used on disk**. It adds up the files, each one once, and doesn't include folders, alternate data streams, the NTFS file table, or anything that couldn't be read. That's why it's lower than the used space Windows shows.
* Some paths in `ProgramData`, `Program Files`, or `Windows` may require administrator permission to read.
* Some USB and virtual drives, as well as drives behind certain storage controllers, provide no health data through Windows Storage cmdlets.
* App leftover detection is conservative and can still flag folders used by installed software.
* Concurrent disk changes can interrupt operations. If a permanent deletion is interrupted partway through, the item is blocked from restoring, and you can finish the deletion later with a new confirmation. Deletion totals in History count completed operations only.
* If a restore to another drive is interrupted during the copy, the partial file at the destination isn't deleted automatically, because DiskSnoop can't prove it created that file. The item stays in the quarantine, and restoring it is refused until you remove the partial file manually.
* Without detection of synced folders (for example, when a policy blocks PowerShell), moving to the quarantine and hash verification of duplicates are unavailable.
* Cleanup evidence cannot establish whether an app is currently using a file, a runtime version is obsolete, or a build can be recreated. Possible installers in Downloads require evidence in the name or format. DiskSnoop preserves original modification dates. Dates before 1990 or significantly in the future are treated as unreliable age signals. A modification date does not indicate last use. Reports generated before the refined protection rules remain readable. Scan again before moving their items or items that have changed.
* The portable build cannot replace its executable while it is running.
* Some Windows error messages may appear in the system language.

## Development

Use Node.js 22.12 or later with npm on Windows. Run these commands from the repository root.

### Run locally

```powershell
npm install
npm run dev
```

The native engine is optional during development: without it, scans use the Node engine. To build it, install Rust (`x86_64-pc-windows-msvc`) and the Visual Studio C++ build tools, then run `npm run build:engine`. `npm run dist` needs it and builds it before packaging.

`npm run dev` and `npm start` first build the renderer bundle (`npm run build`, with esbuild) into `src/renderer/dist/`, which is not versioned.

### Run checks and tests

```powershell
npm run check
npm run lint
npm test
npm run test:e2e
npx knip
```

- `npm run check` checks the syntax of every JavaScript file in the app, the scripts and the benchmarks.
- `npm run lint` runs ESLint and fails only on new problems. Problems that already existed when ESLint was added are recorded in `eslint-baseline.json`. Whoever fixes one must run `npm run lint:baseline` in the same change, or lint fails, so the problem cannot come back. That command only lowers the record: accepting a new problem requires `node scripts/lint.js --update-baseline --allow-new` and a reviewed reason.
- `npm test` builds the bundle and runs the suite with `node --test`.
- `npm run test:e2e` starts the real app with Playwright, always with isolated data under `tmp/bench/` (never yours). To test the packaged executable, set `E2E_EXECUTABLE` to `release\win-unpacked\DiskSnoop.exe`.
- Benchmarks: see [`bench/README.md`](bench/README.md).

Tests cover quarantine safeguards, rendered translations, AppX protection, installed-app inventory caching, Authenticode, the initial window theme, responsive detail panels, scrolling, and summaries copied for review. Review Knip findings manually because Electron, HTML, and dynamic entry points can produce false positives.

### Build for Windows

```powershell
npm ci
npm run dist
```

The NSIS installer, portable executable, `latest.yml`, and `SHA256SUMS.txt` are written to `release/`. `SHA256SUMS.txt` is computed from the final artifacts, and the command fails if any of them doesn't match. `npm run dist` doesn't publish anything. To build only the portable executable, run:

```powershell
npm run dist:portable
```

Setup installs into `%LOCALAPPDATA%\Programs\DiskSnoop` for the current user without requiring administrator permission.

### Publish to GitHub Releases

1. Confirm the version in `package.json`.
2. Run the checks:

   ```powershell
   npm run check
   npm test
   ```

3. Build and check the artifacts:

   ```powershell
   npm run dist
   npm run release:verify
   ```

   `release:verify` uses the version in `package.json` and succeeds only when Setup, Portable, the `.blockmap`, `latest.yml`, and `SHA256SUMS.txt` match each other.

4. Create and push the matching tag:

   ```powershell
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

5. Attach these files from `release/`:

   * `DiskSnoop-Setup-X.Y.Z-x64.exe`
   * `DiskSnoop-Setup-X.Y.Z-x64.exe.blockmap`
   * `latest.yml`
   * `DiskSnoop-Portable-X.Y.Z-x64.exe`
   * `SHA256SUMS.txt`

   Without `SHA256SUMS.txt`, the portable build refuses the update starting with 1.14.1.

The installed build can update directly from an older version when the release includes the matching installer, `latest.yml`, and blockmap.

## Contributing

Before reporting a bug or suggesting a change, check for an existing discussion and open a GitHub issue if needed. For a bug report, include your DiskSnoop version, Windows version, and steps to reproduce it. [Issues](https://github.com/Fish7w7/DiskSnoop/issues)

To submit a change, fork the repository, create a branch, and run the relevant checks. Open a pull request describing the change and how you validated it. [Pull requests](https://github.com/Fish7w7/DiskSnoop/pulls)
