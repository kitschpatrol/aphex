# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries are drafted with LLM assistance via [Chagent](https://github.com/kitschpatrol/chagent).

## [0.3.2] - 2026-12-31

### Fixed

- Let Node.js exit while an `aphex-swift` interactive session is idle, without requiring a call to `interactiveSessionStop()`. Keep Node.js running while commands are in progress.
- Clear the one-second kill timer when `aphex-swift` closes so `interactiveSessionStop()` no longer delays Node.js exit.

### Documentation

- Correct the README link about missing macOS photo library permission prompts in the VS Code terminal.
- Clarify in the `interactiveSessionStart()` API documentation that idle sessions end when Node.js exits.

### Maintenance

- Add a regression test that verifies Node.js finishes queued photo lookups and exits without explicitly stopping the interactive session.

## [0.3.1] - 2026-12-31

### Changed

- Report which step failed during `photos-gui` exports. Include the underlying photo and album lookup errors and distinguish a failed UUID lookup from a match that Photos.app left unselected.

### Fixed

- Retry clicking View > Library in `photos-gui` when Photos.app rebuilds its menus during launch.
- Look up photos directly by UUID in the `applescript` engine to avoid scanning the entire library for each export.

### Documentation

- Generate command, argument, and option tables from CLI help in the `aphex-swift` README, including a usage section for `aphex interactive`.
- Clarify how to compile with `-D USE_ASSET_MODIFICATION_DATE` to use `PHAsset.modificationDate` in place of file modification dates.

### Maintenance

- Import `processImage` directly from the package entry in the image worker and remove `importx` and the `PISCINA_WORKER_META_URL` workaround. Use `tsx` to load TypeScript in worker threads during tests.
- Quit Photos.app after the export engine tests only if it was closed when the suite started.
- Run `swift format` in `pnpm fix`, enforce strict Swift formatting in `pnpm lint`, and clear warnings in `aphex-swift`.
- Update the runtime dependencies `exiftool-vendored`, `fast-equals`, `image-size`, `lognow`, and `piscina`.
- Update development tools including `tsdown`, `tsx`, `globby`, `chagent`, `mdat-plugin-cli-help`, and the shared configuration. Remove the unused `pretty-bytes` and `pretty-ms` dependencies.
- Update pnpm to 12.31.0 to fix skill directory creation in CI and move the ESLint 10 exception for `eslint-plugin-jsx-a11y` to a peer dependency override.
- Use `git merge-base --is-ancestor` to verify that release tags point to commits on the default branch and update `github-action-release-changelog` to 3.0.1.
- Add `macos` to the npm package keywords.

## [0.3.0] - 2026-12-04

### Changed

- **Breaking:** Fail the export when `swift-render` fails and name the photo in the error. Select `photos-gui` explicitly to export through the Photos.app export sheet.

### Removed

- **Breaking:** Remove `exportDegraded` from TypeScript export results and newly written image metadata. Sync no longer re-exports a photo solely because an older export carries that flag.

### Fixed

- Use Homebrew's `mozjpeg` for JPEG compression. Aphex looks under `$HOMEBREW_PREFIX`, defaults to `/opt/homebrew`, and shows a `brew install mozjpeg` hint if the encoder is missing.

### Documentation

- Document how to recover from a render failure by choosing another export engine, such as `swift-photokit` to export the image stored in the library.
- Remove `guetzli` from the Homebrew installation instructions. Explain that Homebrew keeps `mozjpeg` off `PATH`, ImageMagick checks transparency and resizes images, and `ffmpeg` is only needed for SSIM and PSNR metrics when `logSimilarity` is enabled.
- Document `brewpub` as the tool used to publish the Homebrew formula.

### Maintenance

- Remove the unused `guetzli` and `sips` JPEG encoder paths and the unreachable lossless JPEG option.
- Test that a failed render leaves the export directory empty, and cover JPEG encoding with Homebrew's `mozjpeg` and the error shown when it is missing.
- Update pnpm to 12.26.0 and tsdown to 0.23.8, move `esbuild` build approval to pnpm workspace permissions, and remove the package release-age exceptions.
- Update the GitHub Actions that sync repository metadata and open dependency update pull requests.

## [0.2.0] - 2026-12-03

### Added

- Export edited photos at the full quality of File → Export in Photos.app, without automating its GUI. `aphex export --format` renders a photo and its edits again from the original image as JPEG, PNG, TIFF, or HEIC, with options for JPEG quality, TIFF bit depth, color profile, maximum size, and metadata.
- Add the `swift-render` export engine, configured through `exportOptions.swiftRenderOptions`, which brings the same rendering to the TypeScript library.
- Keep the transparency of edited photos, which Photos.app flattens onto white. `--preserve-alpha` (`preserveAlpha`) keeps the alpha channel in PNG and TIFF files, and `--background` (`background`) flattens onto a color of your choosing instead.
- Expose `exportDegraded` in TypeScript export results when a GUI fallback falls short of the requested settings, and report the engine that actually wrote the file in `exportEngine`.

### Changed

- Export edited photos, and unedited RAW, PNG, PSD, and TIFF photos, through `swift-render` by default instead of `photos-gui`. The pixels are the same, exports are several times faster, and Photos.app no longer takes over the screen. If a render fails, Aphex logs a warning and exports the photo through `photos-gui` with matching settings.
- Delete out-of-date exports at the end of a successful sync instead of at its start, so that a run that fails partway leaves the existing exports in place.
- Record the engine that produced a file in its metadata. An export that fell short of its options, because a render failed and the Photos.app GUI couldn't do the same, is exported again on the next sync.
- Keep the transparency of edited photos by default, where it was previously flattened onto white. Transparency in an edited photo is now detected from its original, and `engineEditedAlpha` defaults to `swift-render`.
- Export photos again on the first sync after upgrading, because the export options recorded in existing exports no longer match.
- Ship a notarized `aphex-swift` binary.
- **Breaking:** Require `exportOptions.swiftRenderOptions` in fully specified `ExportOptions` objects. `mergeDefaultExportOptions()` supplies the new defaults.
- Validate `swiftRenderOptions` before exporting. Round fractional size limits down to whole pixels and accept a leading `#` in background colors.

### Fixed

- Fail with an error naming the stalled step, instead of hanging, when the `photos-gui` engine can't find a control in Photos.app within 15 seconds. Unknown UUIDs and empty albums now raise errors too.
- Honor `tiffBitDepth: 16` in the `photos-gui` engine. The "16 Bit" checkbox was never ticked, so TIFF exports were always 8 bit.
- Skip the transparency check for camera raw photos, which failed unless ImageMagick had a raw delegate installed.
- Return the file Photos.app actually wrote from the `applescript` engine, which names its JPEG after the original with a `.jpeg` extension. The returned path didn't exist unless the original already had that extension.
- Export the original file from the `applescript` engine when asked to. The request was phrased in a way Photos.app ignores, so a rendered JPEG came out regardless.
- Keep photos that share a title or file name from overwriting each other when `aphex export` exports them together. The later one now gets the end of its UUID added to its name.
- Report why an `aphex export` failed, instead of a generic message.
- Pass identifiers containing characters such as `$`, `#`, `~`, and parentheses correctly in interactive sessions.
- Close the Photos.app export dialogs when a `photos-gui` export fails. They were left open, and every later export failed until someone closed them.
- Stop a render that timed out. It kept running in the background of an interactive session, where it could disturb later renders. The session now ends itself, and the library starts a new one for the commands that were waiting.
- Export through the `photos-gui` engine on macOS 27. Photos.app 12 moved the View → Library menu item and the buttons of the export folder dialog, so exports failed, and left a dialog open that blocked later ones.
- Start exiftool again when it's needed after `interactiveSessionStop()` or `endExiftool()` has ended it. Reading or writing metadata later in the same process failed with "BatchCluster has ended".
- Bring Photos.app to the foreground before sending export keystrokes and wait for it to finish quitting when `photos-gui` launched it.
- Ignore unrelated AppleScript diagnostics when collecting `photos-gui` output paths and include the requested UUID in errors.
- Keep `aphex export` errors matched to the right request when multiple commands are queued in an interactive session.
- Restart an interactive session that exits unexpectedly after answering a command and carry on with the commands still waiting in the queue.
- Preserve replacement exports during sync when their paths differ only in case on a case-insensitive volume, and keep a photo’s stale export if no replacement is produced.
- Keep exporting edited photos when their original files cannot be inspected for transparency.
- Recognize up-to-date exports on repeat syncs when optional settings such as render size limits or background color are omitted from stored metadata.
- Remove the temporary export directory when `swift-render` fails.

### Documentation

- Document the export engines, the render and transparency options, how rendering works, and the Photos.app and macOS versions it has been checked against, in both readmes.
- Describe every export, metadata, and sync option, and the photo and album types, in JSDoc.
- Correct the readme's example results and tool requirements, and its claim that exports never write to the library: `metadataOptions.syncToEdited` copies tags onto the edited image stored in the library.
- Add Homebrew installation instructions to the native CLI readme and clarify its JSON output, exported paths, and plain-text errors.
- Explain how rendering handles third-party edits and which library metadata is available in rendered files, including the limitation on identified people’s names.
- Document ad hoc signing for local builds and Keychain setup for notarizing the CLI before publishing to npm and Homebrew.

### Maintenance

- Add `scripts/render-audit.ts`, which exports an album through both `swift-render` and `photos-gui` and compares the files, for checking the private Photos APIs after a macOS update.
- Allow building without the Developer ID certificate by signing ad hoc with `APHEX_CODESIGN_IDENTITY=-`.
- Draft changelog entries with chagent and notarize the binary as part of releases.
- Refresh dependencies, including exiftool-vendored 39.4 and type-fest 6, and update pnpm to 12.25.1 along with shared-config, tsdown, and Vitest.
- Update the dependency-update and repository-metadata workflows.
- Refresh runtime requirements for `fast-equals` to `^6.4.3`, `image-size` to `^2.3.0`, and `lognow` to `^0.8.10`.
- Refresh the GitHub release and changelog extraction actions.
- Link the tsdown agent skill through pnpm.
- Adapt internal metadata and sync helpers to the updated lint rules and remove redundant local changelog lint configuration.
- Extend integration tests to compare native renders with Photos.app exports and cover transparency, AppleScript originals, GUI fallback, sync recovery, and interactive-session cleanup.

## [0.1.6] - 2026-11-01

### Maintenance

- Refresh runtime requirements for Execa, exiftool-vendored, equality checks, and logging.
- Refresh build/test/lint tooling and pnpm, build before lint/fix, check generated native CLI help, and configure repository skills through pnpm.
- Run dependency-update automation monthly, tolerate empty link-check inputs, exclude loopback URLs, and refresh GitHub release actions.

## [0.1.5] - 2026-10-07

### Changed

- **Breaking:** Restrict supported Node.js versions to `^24.16.0 || >=26.3.0`, excluding Node 25 and earlier Node 26 releases.

### Fixed

- Catch ExifTool shutdown failures to avoid unhandled rejections and preserve the expected SIGINT/SIGTERM exit status.

### Documentation

- Separate library and CLI installation guidance, add one-off `npx` and global npm examples, and document the supported Node.js range.

### Maintenance

- Refresh runtime dependencies, including exiftool-vendored 39, Execa, filesystem utilities, equality checks, and logging.
- Refresh contributor tools and TypeScript configuration, and add repository skill synchronization during setup.
- Add scheduled and manually runnable dependency-update automation, update repository metadata actions, and fix sitemap-discovery error capture in link checks.

## [0.1.4] - 2026-09-21

### Added

- Distribute the native `aphex` CLI through Homebrew with `brew install kitschpatrol/tap/aphex`, integrating formula publication into releases.

### Documentation

- Add Homebrew installation instructions and clarify the native CLI's query/export scope and the library's additional image-processing dependencies.

### Maintenance

- Refresh runtime dependencies, including exiftool-vendored 38, image-size, logging, worker pooling, and type utilities.
- Upgrade contributor tooling to pnpm 12 and Vitest 5, update build invocation and TypeScript configuration, refresh shared-config, and pin GitHub Actions revisions.

## [0.1.3] - 2026-08-25

### Changed

- **Breaking:** Raise the minimum supported Node.js version from 22.18.0 to 24.16.0.

### Fixed

- Report explicit errors for missing photo information and empty exports, and preserve underlying causes in AppleScript export and image-inspection errors.

### Documentation

- Correct links to the VS Code preview extension, Photos permissions reference, npm package, and license.

### Maintenance

- Refresh runtime dependencies, including Execa 10, exiftool-vendored 37, logging, and worker pooling, and update Swift ArgumentParser to 1.8.2.
- Upgrade contributor tooling to shared-config 8, TypeScript 6, and pnpm 11.22, refresh build/test dependencies, and adapt code to stricter lint and type checks.
- Add automated repository and homepage link checks, plus VS Code lint/fix tasks.
- Restrict GitHub release automation to version tags on the default branch and update npm publishing to use a one-time password.

## [0.1.2] - 2026-05-16

### Maintenance

- Refresh runtime requirements for type checks, ExifTool, filesystem utilities, and logging.
- Migrate contributor tooling to pnpm 11 and its `allowBuilds` configuration, and refresh build, test, and lint dependencies.
- Pass the npm authentication token directly to the publishing process.

## [0.1.1] - 2026-04-29

### Documentation

- Correct the README license badge's destination URL.

### Maintenance

- Update the declared `exiftool-vendored` requirement to `^35.19.0`.
- Refresh shared-config, contributor prompts, and pnpm tooling.

## [0.1.0] - 2026-04-22

### Added

- Distribute a typed ESM package for Node.js 22.18 or newer with a bundled native `aphex` CLI for Apple Silicon Macs running macOS 15 or newer.
- Provide `exportPhoto` and `exportPhotos` for exporting photos, albums, or mixed identifiers using UUIDs, nested album paths, filenames, or titles, with duplicate photos consolidated.
- Select PhotoKit, Photos GUI, AppleScript, or direct file copying according to image format, edit state, and transparency.
- Configure filename precedence, slugging, extension normalization, and UUID suffixes, automatically enabling suffixes when batch filename collisions are detected.
- Support optional resizing and PNG/JPEG/WebP/AVIF compression with quality and size controls, transparency-specific settings, format passthrough, parallel processing, and SSIM/PSNR/DSSIM reports.
- Preserve selected ICC color profiles or normalize images to a configured color space, including profile preservation during PSD conversion.
- Support configurable XMP metadata migration and validation for creators, credits, descriptions, labels, and preserved filenames.
- Persist photo information and export settings in XMP metadata to skip unchanged outputs, re-export changed photos, force updates, and optionally delete stale files.
- Expose `getPhotoInfo` and `getAlbumInfo` queries returning typed photo resources, dates, UUIDs, and album paths, with optional case-sensitive matching.
- Provide JSON photo/album queries, native exports, and an interactive CLI, including whole-library queries, original-only exports, destination selection defaulting to the current directory, case-sensitive matching, help, and version flags.
- Accept deeply partial configuration and expose `ExportOptions`, `ExportResult`, default options, `mergeDefaultExportOptions`, and `IMAGE_MIME_TYPES`/`ImageMimeType` for typed integrations.
- Expose persistent native sessions through `interactiveSessionStart`/`interactiveSessionStop` and explicit ExifTool cleanup through `endExiftool`.
- Allow consumers to inject a custom logger through `setLogger`.

### Documentation

- Document installation, external image tools, Photos permissions, identifier syntax, configuration, library/CLI examples, and local-library limitations.

### Maintenance

- Establish TypeScript/Swift builds, packaged assets and workers, package validation, Vitest tests and coverage, linting, and GitHub release/metadata automation.

[0.1.0]: https://github.com/kitschpatrol/aphex/releases/tag/v0.1.0
[0.1.1]: https://github.com/kitschpatrol/aphex/compare/v0.1.0...v0.1.1
[0.1.2]: https://github.com/kitschpatrol/aphex/compare/v0.1.1...v0.1.2
[0.1.3]: https://github.com/kitschpatrol/aphex/compare/v0.1.2...v0.1.3
[0.1.4]: https://github.com/kitschpatrol/aphex/compare/v0.1.3...v0.1.4
[0.1.5]: https://github.com/kitschpatrol/aphex/compare/v0.1.4...v0.1.5
[0.1.6]: https://github.com/kitschpatrol/aphex/compare/v0.1.5...v0.1.6
[0.2.0]: https://github.com/kitschpatrol/aphex/compare/v0.1.6...v0.2.0
[0.3.0]: https://github.com/kitschpatrol/aphex/compare/v0.2.0...v0.3.0
[0.3.1]: https://github.com/kitschpatrol/aphex/compare/v0.3.0...v0.3.1
[0.3.2]: https://github.com/kitschpatrol/aphex/compare/v0.3.1...v0.3.2
