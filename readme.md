<!-- // @case-police-ignore VSCode -->

<!-- title -->

# @kitschpatrol/aphex

<!-- /title -->

<!-- badges -->

[![NPM Package @kitschpatrol/aphex](https://img.shields.io/npm/v/@kitschpatrol/aphex.svg)](https://www.npmjs.com/package/@kitschpatrol/aphex)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/mit)
[![Homebrew](https://img.shields.io/badge/Homebrew-kitschpatrol%2Ftap%2Faphex-FBB040?logo=homebrew&logoColor=white)](https://github.com/kitschpatrol/homebrew-tap/blob/HEAD/Formula/aphex.rb)

<!-- /badges -->

<!-- short-description -->

**Apple Photos Export. TypeScript library and CLI tool to export and process images and albums from your macOS Photos.app library.**

<!-- /short-description -->

> [!WARNING]
>
> **Aphex is still under development. It should not be considered suitable for general use until a 1.0 release.**
>
> This project is open-sourced as a curiosity and for my own convenience, but I suspect it's too niche to be of wide interest or utility. I don't currently plan to spend time adding features for more general use-cases.
>
> It won't work in CI pipelines. It can only target the system's active Photos.app library. It requires an Apple Silicon (`arm64`) Mac. It has not been tested against iCloud Photos libraries, and assets kept only in the cloud (via "Optimize Mac Storage") are unlikely to export successfully.
>
> If you are looking for a proper Apple Photos.app mass-export or backup solution, **I highly recommend using [osxphotos](https://github.com/RhetTbull/osxphotos) instead**.

## Overview

Aphex is a TypeScript library for exporting images and albums from your local macOS Photos.app library via a Node-compatible runtime.

It makes it simple to export high-quality versions of specific photos or albums from your Photos.app library via a path-like syntax. It can also (optionally) perform image resizing, compression, metadata migration, metadata validation, and color space normalization.

I created this library for integration in static website content management asset pipelines, and to attempt to work around some issues related to [exporting high-quality versions of edited images](https://github.com/RhetTbull/osxphotos/discussions/1522) from the Photos.app library. (See the [unplugin-aphex](https://github.com/kitschpatrol/unplugin-aphex) project for an additional layer of integration with various build tools, and the [vscode-aphex-preview](https://github.com/kitschpatrol/vscode-aphex-preview) plugin for hover previews of Aphex links in VS Code.)

This repository also embeds the `aphex-swift` CLI project, which provides a minimal and performant wrapper around parts of Apple's PhotoKit framework, and around the private frameworks Photos.app renders edited photos with. It's not really intended for direct use beyond querying the Photos library and exporting from it. It provides just enough functionality to support the parts of the methods provided by the `aphex` TypeScript library that can only be implemented natively.

<!-- /* spell-checker:disable */  -->

The name "Aphex" is a concatenation of **A**pple **PH**otos **EX**port.

<!-- /* spell-checker:enable */  -->

## Getting started

<!-- dependencies -->

### Dependencies

- [Node.js](https://nodejs.org/) 24.16.0 or newer (specifically `^24.16.0 || >=26.3.0`)
- Supported operating systems: macOS

<!-- /dependencies -->

Requires an Apple Silicon (`arm64`) Mac with Photos.app installed. No Intel (`x86_64`) build of the bundled native binary is provided.

### Installation

Pick the option that matches how you plan to use it.

#### Library installation

Add it to your project to import the TypeScript API. This also puts the `aphex` CLI on your project's path:

```sh
npm install @kitschpatrol/aphex
```

Full image processing functionality also requires a number of command-line tools available via [Homebrew](https://brew.sh):

```sh
brew install libavif mozjpeg imagemagick webp dssim ffmpeg guetzli oxipng
```

| Tool          | Used for                                                                  |
| ------------- | ------------------------------------------------------------------------- |
| `libavif`     | AVIF encoding                                                             |
| `mozjpeg`     | JPEG encoding                                                             |
| `webp`        | WebP encoding (lossy, lossless, and near-lossless)                        |
| `oxipng`      | PNG optimization                                                          |
| `guetzli`     | High-quality JPEG recompression (used when size budgets require)          |
| `imagemagick` | General-purpose conversion, color profile handling, transparency checks   |
| `ffmpeg`      | Media probing used by some conversion paths                               |
| `dssim`       | Perceptual similarity metrics (only needed if `logSimilarity` is enabled) |

If you skip image processing (`processOptions: 'disabled'`) you can omit all of these but `imagemagick`, which is also used to check whether a photo has transparency when picking an export engine.

#### CLI installation

Note that the Aphex CLI does _not_ expose all the functionality from the TypeScript library. It's a native bridge focused on querying your library for images and metadata, and also certain fast-path export strategies.

Run it once without installing:

```sh
npx @kitschpatrol/aphex
```

Or install it globally with Homebrew:

```sh
brew install kitschpatrol/tap/aphex
```

Or install it globally with npm:

```sh
npm install --global @kitschpatrol/aphex
```

### Permissions

In most cases, the application invoking aphex should request permission to access your Photos.app library on first use.

In certain situations, like executing commands in a VS Code terminal, can [fail to prompt for permission](https://errorism.dev/issues/microsoft-vscode-vscode-terminal-doesnt-allowrequest-permissions-to-access-media-devices). You can work around this through some _highly inadvisable_ direct manipulation of the [permissions database](https://web.archive.org/web/https://www.rainforestqa.com/blog/macos-tcc-db-deep-dive):

For example, to grant photo library permission to VS Code:

```sh
sqlite3 ~/Library/Application\ Support/com.apple.TCC/TCC.db "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier) VALUES ('kTCCServicePhotos', 'com.microsoft.VSCode', 0, 2, 3, 1, 'UNUSED');"
```

To revoke photo library permissions:

```sh
tccutil reset Photos com.microsoft.VSCode
```

Adapt the application identifiers (e.g. `com.microsoft.VSCode`) as required to suit your situation.

To get an application's bundle identifier:

```sh
osascript -e 'id of app "Cursor"'
```

## Usage

Aphex tries to be generous in what it accepts as valid image identifiers.

It imagines the contents of your Photos.app library as a hierarchical file system of folders, albums, and photos, where the "name" of each photo is either its filename or, if set, its title.

This lets you access specific photos in specific albums via a path-like syntax.

By default, different [export engines](#export-engines) are used for different types of images. The default configuration prioritizes image quality over export speed.

Edited photos get special treatment. The edited image that Photos.app keeps in its library is a fairly compressed JPEG or HEIC, and that file is all that PhotoKit will hand over. Photos.app itself does better when you choose File → Export, because it renders the edits again from the original image. By default, Aphex performs the same render through the private frameworks Photos.app uses, which gives the same pixels as the export sheet without touching the GUI.

### Library

#### API

Aphex provides two main export functions, one for individual photos, and one that can take an arbitrary number of identifiers / albums:

##### `exportPhoto`

```ts
function exportPhoto(
  identifier: PhotoInfo | string,
  destinationDirectory: string,
  options?: PartialDeep<ExportOptions>,
): Promise<ExportResult>
```

##### `exportPhotos`

```ts
function exportPhotos(
  identifiers: Array<AlbumInfo | PhotoInfo | string>,
  destinationDirectory: string,
  options?: PartialDeep<ExportOptions>,
): Promise<ExportResult[]>
```

The `options` parameter accepts a deeply partial `ExportOptions` object. All fields have sensible defaults, so you only need to specify what you want to override.

| Option group      | Description                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exportOptions`   | Controls which [export engine](#export-engines) is used per image type, file naming conventions (sluggify, UUID fragment, extension normalization), and the render settings of the `swift-render` and `photos-gui` engines.                                                                                                                                 |
| `processOptions`  | Controls image processing: color profile normalization (`preserveColorProfiles`, `defaultColorProfile`), compression format and quality (`lossyFormat`, `lossyQuality`, `losslessFormat`), max dimensions and file size (`maxDimensionsPixels`, `maxFileSizeBytes`), and format passthrough (`passthroughFormats`). Set to `'disabled'` to skip processing. |
| `metadataOptions` | Controls which XMP tags are copied from a photo's original file to the exported image (`tagsToSync`: creator, credit, description, label, preserved file name), and whether they are validated. Set to `'disabled'` to skip metadata management.                                                                                                            |
| `syncOptions`     | Controls incremental export behavior: diff strategies (`diffStrategies`), whether to delete stale files once the export has succeeded (`deleteTarget`, `deleteOthers`), and force re-export (`forceUpdate`). Set to `'disabled'` to skip sync.                                                                                                              |

See the [`ExportOptions` type](https://github.com/kitschpatrol/aphex/blob/main/src/index.ts) and the inline JSDoc on each field in [`src/pipeline/`](https://github.com/kitschpatrol/aphex/tree/main/src/pipeline) for the full set of options.

##### Export engines

An engine is a way of getting an image file out of the Photos.app library. The `engineEdited`, `engineEditedAlpha`, `engineOriginal`, and `engineOriginalAlpha` export options each take either a single engine or a map from image format to engine.

| Engine           | How it gets the file                                                                                 | Edited photos                   |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------- |
| `swift-render`   | Renders the original image and its edits again with the private frameworks Photos.app uses.          | Same as File → Export           |
| `photos-gui`     | Drives the Photos.app export sheet with AppleScript GUI automation. Slow, and takes over the screen. | Same as File → Export           |
| `swift-photokit` | Asks PhotoKit for the image stored in the library. Fast, and originals come out untouched.           | The compressed image in library |
| `file-system`    | Copies the file straight out of the library folder.                                                  | The compressed image in library |
| `applescript`    | Uses the `export` command of the Photos.app AppleScript dictionary.                                  | A JPEG, format can't be chosen  |

`swift-render` is the default for edited photos, and for original photos in lossless and raw formats. It writes JPEG, PNG, TIFF, or HEIC files, converts between color profiles, and scales images down, all configured through `exportOptions.swiftRenderOptions`:

```ts
// A 16 bit Display P3 TIFF, straight from the render with no further processing
const result = await exportPhoto('Pets/Tiny', '~/Desktop', {
  exportOptions: {
    swiftRenderOptions: {
      bitDepth: 16,
      colorProfile: 'display-p3',
      format: 'tiff',
    },
  },
  processOptions: 'disabled',
})
```

Some things to know about `swift-render`:

- It depends on private Photos APIs, so a macOS update can break it. It has been checked against Photos.app 10.0 on macOS 15.6 and Photos.app 12.0 on macOS 27.2. If a render fails for any reason, Aphex logs a warning and exports the photo through `photos-gui` instead, with export sheet settings that match `swiftRenderOptions`. The result is the same image, except that the export sheet can't keep transparency or use a background color, and has only four levels of JPEG quality and a single size limit. A photo that came out differently for one of those reasons is exported again on the next sync.
- Edits made with third-party editing extensions can't be rendered again, because only the extension understands its own edit data. For those photos the edited image stored in the library is converted instead, which is also what Photos.app does.
- With `includeMetadata` it writes the same title, caption, and keywords as Photos.app, but not the names of people identified in the photo. macOS doesn't let other apps read those from the library.

`swift-render` is also the only engine that can keep the transparency of an edited photo. Photos.app flattens transparent photos onto white, both in its export sheet and in the edited image it stores. Two options change that:

- `preserveAlpha`, which Aphex turns on by default, keeps the transparency in PNG and TIFF files.
- `background`, set to an sRGB color like `'ff8800'`, flattens the transparency onto that color instead of white, in any format.

Either way a transparent photo is rendered twice, once for its colors and once for its alpha channel, so it takes about three times as long. Unedited photos with transparency go through `swift-photokit` by default, since the original in the library is already intact.

The [`render-audit`](scripts/render-audit.ts) script exports an album through both `swift-render` and `photos-gui` and compares the results pixel by pixel.

Functions are also provided for querying the contents of the Photos.app library:

##### `getPhotoInfo`

```ts
function getPhotoInfo(
  identifiers: string | string[],
  caseSensitive?: boolean, // Defaults to false
): Promise<PhotoInfo[]>
```

```ts
const [info] = await getPhotoInfo('Pets/Tiny')
console.log(info.uuid, info.original.fileName, info.dateCreated)
```

##### `getAlbumInfo`

```ts
function getAlbumInfo(
  identifiers: string | string[],
  caseSensitive?: boolean, // Defaults to false
): Promise<AlbumInfo[]>
```

```ts
const [album] = await getAlbumInfo('Pets')
console.log(album.uuid, album.estimatedAssetCount)
```

#### Logging

Aphex logs progress and warnings via [lognow](https://github.com/kitschpatrol/lognow). You can inject your own logger:

```ts
import { setLogger } from '@kitschpatrol/aphex'

setLogger(console)
```

#### Examples

##### Exporting a photo by filename

Let's assume you have an album named "Trip" in your Photos.app library containing a photo with the filename "IMG_1922.jpeg":

```ts
const result = await exportPhoto('Trip/IMG_1922.jpeg', '~/Desktop')

// '/Users/$USER/Desktop/img_1922.png'
console.log(result.path)
```

With the default options, the exported file gets a lowercase, URL-friendly name, and comes out as a PNG. Both can be changed, see `exportOptions.fileNameSluggify` and `processOptions`.

Lookups are case-insensitive by default. Albums nested in folders are also supported, just add them to the identifier path:

```ts
const result = await exportPhoto('Astrophotography/Regulus/IMG_2036.jpeg', '~/Desktop')
```

##### Exporting a photo by title

Let's assume you have an album named "Pets" containing a photo you've titled "Tiny":

```ts
const result = await exportPhoto('Pets/Tiny', '~/Desktop')

// '/Users/$USER/Desktop/tiny.png'
console.log(result.path)
```

##### Exporting a photo by UUID

Let's assume you know the local UUID of the photo you want. (Maybe you looked it up using the `getPhotoInfo` function, or the `aphex` CLI command, or `osxphotos`.)

```ts
const result = await exportPhoto('3AFE81DB-6BDB-42AB-AD27-90EE3A85A404', '~/Desktop')
```

Note that UUIDs are unique to each instance of your Photos.app library, so if you have the same library synced across several machines, you can't expect the identifiers to be consistent. Technically, they aren't _universal_. Apple uses the term "local identifier" internally for this reason. For the sake of concision and consistency with tools like `osxphotos`, this library uses the term "UUID" interchangeably with "local identifier".

##### Exporting an album by name

Let's assume you have an album named "Pets" containing a number of photos. Export them all as follows:

```ts
const results = await exportPhotos(['Pets'], '~/Desktop')
```

##### Exporting an album by UUID

Like photos, albums also have local UUIDs in the Photos.app library.

Let's assume you know the local UUID of the album you want. (Maybe you looked it up using the `getAlbumInfo` function.)

```ts
const results = await exportPhotos(['2768A20C-9BD0-42CB-B464-9D299952D389'], '~/Desktop')
```

The same caveat about UUID consistency across library instances applies here.

##### Exporting a mix of multiple photos and albums

You can mix and match all the identifier forms as you like. Aphex will return a flat list of all the exported photos:

```ts
const results = await exportPhotos(
  [
    // Photo title
    'Pets/Tiny',
    // Photo filename
    'Trip/IMG_1922.jpeg',
    // Photo UUID
    '3AFE81DB-6BDB-42AB-AD27-90EE3A85A404',
    // Album name
    'Astrophotography/Regulus',
    // Album UUID
    '2768A20C-9BD0-42CB-B464-9D299952D389',
  ],
  '~/Desktop',
)
```

### CLI

Aphex uses the bundled aphex-swift CLI tool to query the Photos.app library. The tool allows you to perform simple lookups of photos in your library using the same identifier logic enumerated above. (E.g. searching by file name, album name, title, etc.)

It's exposed as a binary as part of this package, so it's accessible on the command line via `aphex` within the scope of the `@kitschpatrol/aphex` package installation.

The `export` subcommand copies the image stored in the library by default. Pass `--format` to render the photo and its edits again at full quality instead, as described under [export engines](#export-engines):

```sh
aphex export "Pets/Tiny" --destination ~/Desktop --format png --color-profile srgb
```

See the [project's readme](https://github.com/kitschpatrol/aphex/blob/main/native/aphex-swift/readme.md) for additional details.

## Implementation notes

Currently, the TypeScript code bridges via simple CLI calls to the `aphex-swift` binary, which is a wrapper around parts of Apple's PhotoKit framework. This is flexible and fast enough for now, but projects like Kabir Oberai's [node-swift](https://github.com/kabiroberai/node-swift) could be a good alternative for tighter integration between native Swift code and the TypeScript API.

Rendering an edited photo follows what the Photos.app export sheet does internally. `aphex-swift` asks PhotoKit for the original image and the edit data, turns those into an edit "composition" with the private PhotosUIEdit framework, and renders it to a file with the private PhotoImaging framework. Everything private is looked up at runtime, so a macOS release that moves these pieces makes rendering fail with an error instead of breaking the whole tool. See [`PhotoRenderer.swift`](native/aphex-swift/Sources/PhotoRenderer.swift) for the details, and [`PhotoRendererAlpha.swift`](native/aphex-swift/Sources/PhotoRendererAlpha.swift) for how transparency is kept.

Also, this library bundles a bunch of generically useful image processing functionality, which should probably live in a separate package.

## Resources

- [Ole Begemann on PhotoKit’s data model](https://oleb.net/2018/photos-data-model/)

## Maintainers

[kitschpatrol](https://github.com/kitschpatrol)

### Building

`pnpm build` builds the TypeScript library and the `aphex-swift` binary, and signs the binary with the maintainer's Developer ID certificate. On a machine without that certificate, such as a test VM, sign ad hoc instead:

```sh
APHEX_CODESIGN_IDENTITY=- pnpm build
```

### Releasing

`pnpm release` bumps the version, updates the changelog, builds and signs the `aphex-swift` binary, notarizes it with Apple, and then publishes to npm and Homebrew. The notarization step (`pnpm notarize`) reads its credentials from a Keychain profile named `notarytool`.

To save notarization credentials in that Keychain profile:

```sh
xcrun notarytool store-credentials notarytool --apple-id <apple-id-email> --team-id <team-id>
```

With the Apple ID and team ID supplied, `notarytool` prompts securely for the app-specific password.

## Acknowledgments

Thank you to [Rhet Turnbull](https://github.com/RhetTbull) for creating [osxphotos](https://github.com/RhetTbull/osxphotos), which informed some of the export pipelines in this library.

Aphex borrows a technique from [Andreas Bentele](https://github.com/abentele)'s [PhotosExporter](https://github.com/abentele/PhotosExporter) for extracting semi-private values from `PHAssetResource` objects.

<!-- contributing -->

## Contributing

[Issues](https://github.com/kitschpatrol/aphex/issues) are welcome and appreciated.

Please open an issue to discuss changes before submitting a pull request. Unsolicited PRs are unlikely to be merged.

This repository uses [ksc](https://github.com/kitschpatrol/shared-config) to handle linting and formatting with the usual tools, plus [mdat](https://github.com/kitschpatrol/mdat) for readme placeholder expansion, and [chagent](https://github.com/kitschpatrol/chagent) to maintain the [changelog](changelog.md).

<!-- /contributing -->

## Disclaimer

This is an unofficial library and is not affiliated with or blessed by Apple Inc.

The `aphex` CLI only ever reads from your library. The TypeScript library does too, with one exception: with `metadataOptions.syncToEdited`, which is on by default, it copies XMP tags from a photo's original file onto the edited image file that Photos.app keeps for that photo inside the library. Set it to `false` for a strictly read-only export.

Regardless, strange things can happen — please back up your Photos.app library before using this tool.

This tool has _not_ been tested with iCloud-based Photos libraries.

<!-- license -->

## License

[MIT](license.txt) © [Eric Mika](https://ericmika.com)

<!-- /license -->
