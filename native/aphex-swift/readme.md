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

### Command: `aphex`

<!-- cli-help({ command: "./dist/aphex-swift", heading: false }) -->

```txt
OVERVIEW: Query and export images and albums from your macOS Photos.app library

USAGE: aphex <subcommand>

OPTIONS:
  --version               Show the version.
  -h, --help              Show help information.

SUBCOMMANDS:
  album-info              Get album information for given identifiers (UUID,
                          album name, or album path)
  photo-info              Get photo asset information for given identifiers
                          (UUID, file name, image title, album name, or photo
                          path)
  export                  Export photos for given identifiers to a destination
                          directory
  interactive             Start an interactive session that accepts commands
                          from stdin

  See 'aphex help <subcommand>' for detailed help.
```

<!-- /cli-help -->

### Subcommand: `aphex photo-info`

<!-- cli-help({ command: "./dist/aphex-swift", subcommand: "photo-info", heading: false }) -->

```txt
OVERVIEW: Get photo asset information for given identifiers (UUID, file name,
image title, album name, or photo path)

USAGE: aphex photo-info [--case-sensitive] [<identifiers> ...]

ARGUMENTS:
  <identifiers>           Photo or album identifiers (UUIDs, file names, album
                          names, image titles, or photo paths). If no
                          identifiers are provided, returns all photos in the
                          library.

OPTIONS:
  -c, --case-sensitive    Case sensitive matching
  --version               Show the version.
  -h, --help              Show help information.

```

<!-- /cli-help -->

### Subcommand: `aphex album-info`

<!-- cli-help({ command: "./dist/aphex-swift", subcommand: "album-info", heading: false }) -->

```txt
OVERVIEW: Get album information for given identifiers (UUID, album name, or
album path)

USAGE: aphex album-info [--case-sensitive] [<identifiers> ...]

ARGUMENTS:
  <identifiers>           Album identifiers (UUIDs, album names, or album
                          paths). If no identifiers are provided, returns all
                          albums in the library.

OPTIONS:
  -c, --case-sensitive    Case sensitive matching
  --version               Show the version.
  -h, --help              Show help information.

```

<!-- /cli-help -->

### Subcommand: `aphex export`

<!-- cli-help({ command: "./dist/aphex-swift", subcommand: "export", heading: false }) -->

```txt
OVERVIEW: Export photos for given identifiers to a destination directory

USAGE: aphex export [<options>] <identifiers> ...

ARGUMENTS:
  <identifiers>           Photo or album identifiers (UUIDs, filenames, album
                          names, or photo paths)

OPTIONS:
  -c, --case-sensitive    Case sensitive matching
  -o, --originals         Always export original files (ignoring edits)
  -d, --destination <destination>
                          Destination directory for exported photos (defaults
                          to current directory)
  -f, --format <format>   Re-render photos with their edits at full quality and
                          save them in this format, like File > Export in
                          Photos.app (values: jpeg, png, tiff, heic)
        Without this option the image file already stored in the library is
        copied as is, which for edited photos is a compressed JPEG or HEIC.
        Rendering uses private Photos APIs.
  --quality <quality>     JPEG quality from 0 to 1 (requires --format jpeg)
  --bit-depth <bit-depth> Bits per channel, 8 or 16 (requires --format tiff)
  --color-profile <color-profile>
                          Color profile of rendered photos (requires --format)
                          (values: original, most-compatible, display-p3, srgb,
                          adobe-rgb)
  --max-width <max-width> Scale rendered photos down to fit this width in
                          pixels (requires --format)
  --max-height <max-height>
                          Scale rendered photos down to fit this height in
                          pixels (requires --format)
  --include-metadata      Write the title, caption, and keywords to rendered
                          photos (requires --format)
  --include-location      Keep location metadata in rendered photos (requires
                          --format)
  --preserve-alpha        Keep the transparency of rendered photos (requires
                          --format png or tiff)
        Photos.app flattens transparent photos onto white when it exports them.
        This renders such photos twice, so it is slower.
  --background <background>
                          Flatten the transparency of rendered photos onto this
                          color instead of white, as six hexadecimal digits
                          like ff8800 (requires --format)
        The color goes underneath after the edits are applied, so it comes out
        exactly as given. This renders such photos twice, so it is slower.
  --version               Show the version.
  -h, --help              Show help information.

```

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
