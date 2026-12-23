# aphex-swift

**A minimal Swift CLI tool for querying and exporting photos and albums from the macOS Photos.app library, built on PhotoKit and on the private frameworks Photos.app renders edited photos with.**

## Overview

This tool is intended for use by the [Aphex TypeScript library](https://github.com/kitschpatrol/aphex).

It works _only_ with the active system-level Apple photos library. There is no way to define a path to a stand-alone Photos library.

Every command prints JSON, for easy parsing in scripts. Errors are printed to standard error as plain text.

## Installation

The tool is bundled as a binary with the `@kitschpatrol/aphex` NPM package.

To install globally with npm:

```sh
npm install -g @kitschpatrol/aphex
```

Or with Homebrew:

```sh
brew install kitschpatrol/tap/aphex
```

Confirm availability on your path:

```sh
aphex --help
```

## Usage

<!-- cli-help({ command: "./dist/aphex-swift", headingLevel: 2, heading: false }) -->

### Command: `aphex`

Query and export images and albums from your macOS Photos.app library

This section lists top-level commands for `aphex`.

Usage:

```txt
aphex <subcommand>
```

| Command       | Description                                                                                                 |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| `album-info`  | Get album information for given identifiers (UUID, album name, or album path)                               |
| `photo-info`  | Get photo asset information for given identifiers (UUID, file name, image title, album name, or photo path) |
| `export`      | Export photos for given identifiers to a destination directory                                              |
| `interactive` | Start an interactive session that accepts commands from stdin                                               |

| Option           | Description            |
| ---------------- | ---------------------- |
| `--version`      | Show the version.      |
| `--help`<br>`-h` | Show help information. |

_See the sections below for more information on each subcommand._

### Subcommand: `aphex album-info`

Get album information for given identifiers (UUID, album name, or album path)

Usage:

```txt
aphex album-info [--case-sensitive] [<identifiers> ...]
```

| Positional Argument | Description                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `identifiers`       | Album identifiers (UUIDs, album names, or album paths). If no identifiers are provided, returns all albums in the library. _(Optional.)_ |

| Option                     | Description             |
| -------------------------- | ----------------------- |
| `--case-sensitive`<br>`-c` | Case sensitive matching |
| `--version`                | Show the version.       |
| `--help`<br>`-h`           | Show help information.  |

### Subcommand: `aphex photo-info`

Get photo asset information for given identifiers (UUID, file name, image title, album name, or photo path)

Usage:

```txt
aphex photo-info [--case-sensitive] [<identifiers> ...]
```

| Positional Argument | Description                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identifiers`       | Photo or album identifiers (UUIDs, file names, album names, image titles, or photo paths). If no identifiers are provided, returns all photos in the library. _(Optional.)_ |

| Option                     | Description             |
| -------------------------- | ----------------------- |
| `--case-sensitive`<br>`-c` | Case sensitive matching |
| `--version`                | Show the version.       |
| `--help`<br>`-h`           | Show help information.  |

### Subcommand: `aphex export`

Export photos for given identifiers to a destination directory

Usage:

```txt
aphex export [<options>] <identifiers> ...
```

| Positional Argument | Description                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `identifiers`       | Photo or album identifiers (UUIDs, filenames, album names, or photo paths) _(Required.)_ |

| Option                     | Argument          | Description                                                                                                                                                                                                                                                                                     | Type                                                         |
| -------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `--case-sensitive`<br>`-c` |                   | Case sensitive matching                                                                                                                                                                                                                                                                         |                                                              |
| `--originals`<br>`-o`      |                   | Always export original files (ignoring edits)                                                                                                                                                                                                                                                   |                                                              |
| `--destination`<br>`-d`    | `<destination>`   | Destination directory for exported photos (defaults to current directory)                                                                                                                                                                                                                       |                                                              |
| `--format`<br>`-f`         | `<format>`        | Re-render photos with their edits at full quality and save them in this format, like File > Export in Photos.app<br>Without this option the image file already stored in the library is copied as is, which for edited photos is a compressed JPEG or HEIC. Rendering uses private Photos APIs. | `jpeg` `png` `tiff` `heic`                                   |
| `--quality`                | `<quality>`       | JPEG quality from 0 to 1 (requires --format jpeg)                                                                                                                                                                                                                                               |                                                              |
| `--bit-depth`              | `<bit-depth>`     | Bits per channel, 8 or 16 (requires --format tiff)                                                                                                                                                                                                                                              |                                                              |
| `--color-profile`          | `<color-profile>` | Color profile of rendered photos (requires --format)                                                                                                                                                                                                                                            | `original` `most-compatible` `display-p3` `srgb` `adobe-rgb` |
| `--max-width`              | `<max-width>`     | Scale rendered photos down to fit this width in pixels (requires --format)                                                                                                                                                                                                                      |                                                              |
| `--max-height`             | `<max-height>`    | Scale rendered photos down to fit this height in pixels (requires --format)                                                                                                                                                                                                                     |                                                              |
| `--include-metadata`       |                   | Write the title, caption, and keywords to rendered photos (requires --format)                                                                                                                                                                                                                   |                                                              |
| `--include-location`       |                   | Keep location metadata in rendered photos (requires --format)                                                                                                                                                                                                                                   |                                                              |
| `--preserve-alpha`         |                   | Keep the transparency of rendered photos (requires --format png or tiff)<br>Photos.app flattens transparent photos onto white when it exports them. This renders such photos twice, so it is slower.                                                                                            |                                                              |
| `--background`             | `<background>`    | Flatten the transparency of rendered photos onto this color instead of white, as six hexadecimal digits like ff8800 (requires --format)<br>The color goes underneath after the edits are applied, so it comes out exactly as given. This renders such photos twice, so it is slower.            |                                                              |
| `--version`                |                   | Show the version.                                                                                                                                                                                                                                                                               |                                                              |
| `--help`<br>`-h`           |                   | Show help information.                                                                                                                                                                                                                                                                          |                                                              |

### Subcommand: `aphex interactive`

Start an interactive session that accepts commands from stdin

Usage:

```txt
aphex interactive
```

| Option           | Description            |
| ---------------- | ---------------------- |
| `--version`      | Show the version.      |
| `--help`<br>`-h` | Show help information. |

<!-- /cli-help -->

## Examples

### Export an album

Assuming you've installed the package globally, and have an album named "test-album" in your photo library.

```sh
aphex export "test-album" --destination "/Users/mika/Desktop" | jq
```

Or use `swift run` during development:

```sh
swift run aphex-swift export "test-album" --destination "/Users/mika/Desktop" | jq
```

The command prints the paths of the exported files. Piping to [jq](https://jqlang.org/) isn't required, but it cleans up the JSON output.

### Export an edited photo at full quality

By default, `export` copies the image file stored in the library, which for an edited photo is a compressed JPEG or HEIC. Pass `--format` to render the photo and its edits again from the original image instead. This matches what File → Export produces in Photos.app:

```sh
aphex export "test-album/IMG_1922.jpeg" --destination ~/Desktop --format tiff --bit-depth 16 --color-profile display-p3
```

Rendering uses private Photos APIs, so it can stop working after a macOS update. It has been checked against Photos.app 10.0 on macOS 15.6 and Photos.app 12.0 on macOS 27.2.

Edits made with third-party editing extensions can't be rendered again. For those photos the edited image stored in the library is converted to the requested format instead, which is also what Photos.app does.

### Export an edited photo with transparency

Photos.app flattens transparent photos onto white when it exports them, and `--format` alone does the same. Pass `--preserve-alpha` to keep the transparency in a PNG or TIFF file, or `--background` to flatten onto an sRGB color of your own, given as six hexadecimal digits:

```sh
aphex export "test-album/logo.png" --destination ~/Desktop --format png --preserve-alpha
aphex export "test-album/logo.png" --destination ~/Desktop --format jpeg --background ff8800
```

<!-- license -->

## License

[MIT](license.txt) © [Eric Mika](https://ericmika.com)

<!-- /license -->
