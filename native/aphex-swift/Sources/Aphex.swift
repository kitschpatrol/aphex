// The Swift Programming Language
// https://docs.swift.org/swift-book
//
// Swift Argument Parser
// https://swiftpackageindex.com/apple/swift-argument-parser/documentation

import ArgumentParser
import Foundation

// MARK: - Stderr Logging Helper

func logError(_ message: String) {
    if let data = "\(message)\n".data(using: .utf8) {
        FileHandle.standardError.write(data)
    }
}

func getVersion() -> String {
    #if DEBUG
    return "dev"
    #else
    return PACKAGE_VERSION
    #endif
}

@main
struct aphex: ParsableCommand {
    static let configuration = CommandConfiguration(
        abstract: "Query and export images and albums from your macOS Photos.app library",
        version: getVersion(),
        subcommands: [AlbumInfo.self, PhotoInfo.self, Export.self, Interactive.self]
    )
}

struct Interactive: ParsableCommand {
    static let configuration = CommandConfiguration(
        commandName: "interactive",
        abstract: "Start an interactive session that accepts commands from stdin"
    )

    mutating func run() throws {
        // Check Photos access once at the start
        try checkPhotosAccess()

        // Read commands from stdin line by line
        while let line = readLine() {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)

            // Skip empty lines
            if trimmed.isEmpty {
                continue
            }

            // Exit on quit/exit commands
            if trimmed == "exit" || trimmed == "quit" {
                break
            }

            // Parse the line into arguments (respecting quoted strings)
            let arguments = parseArguments(from: trimmed)

            do {
                // Parse and run the command using ArgumentParser
                var command = try aphex.parseAsRoot(arguments)
                try command.run()
            } catch {
                // Use ArgumentParser's built-in error formatting (handles --help, --version, etc.)
                let exitCode = aphex.exitCode(for: error)
                let message = aphex.fullMessage(for: error)
                
                if exitCode == .success {
                    // Help/version output goes to stdout
                    print(message)
                } else {
                    // Errors go to stderr
                    logError(message)
                }
            }

            // Flush stdout to ensure output is sent immediately
            fflush(stdout)

            // A render that timed out can't be stopped and makes further renders unreliable, so
            // end the session. The exit code invites the caller to start a new one.
            if AbandonedRender.isRunning {
                Foundation.exit(AbandonedRender.exitCode)
            }
        }
    }
}

/// Parse a command line string into an array of arguments using POSIX wordexp
func parseArguments(from line: String) -> [String] {
    var result = wordexp_t()
    
    // WRDE_NOCMD disables command substitution for security
    guard wordexp(line, &result, WRDE_NOCMD) == 0 else {
        // Fallback: split on whitespace if wordexp fails
        return line.split(separator: " ").map(String.init)
    }
    
    defer { wordfree(&result) }
    
    var arguments: [String] = []
    for i in 0..<Int(result.we_wordc) {
        if let word = result.we_wordv[i] {
            arguments.append(String(cString: word))
        }
    }
    
    return arguments
}

struct AlbumInfo: ParsableCommand {
    static let configuration = CommandConfiguration(
        commandName: "album-info",
        abstract:
            "Get album information for given identifiers (UUID, album name, or album path)"
    )

    @Flag(name: .shortAndLong, help: "Case sensitive matching")
    var caseSensitive = false

    @Argument(
        help:
            "Album identifiers (UUIDs, album names, or album paths). If no identifiers are provided, returns all albums in the library."
    )
    var identifiers: [String] = []

    mutating func run() throws {
        try checkPhotosAccess()

        guard let albums = getAlbums(identifiers: identifiers, caseSensitive: caseSensitive) else {
            throw ValidationError("No albums found")
        }

        let jsonString = try albums.toJSONString()
        print(jsonString)
    }
}

struct PhotoInfo: ParsableCommand {
    static let configuration = CommandConfiguration(
        commandName: "photo-info",
        abstract:
            "Get photo asset information for given identifiers (UUID, file name, image title, album name, or photo path)"
    )

    @Flag(name: .shortAndLong, help: "Case sensitive matching")
    var caseSensitive = false

    @Argument(
        help:
            "Photo or album identifiers (UUIDs, file names, album names, image titles, or photo paths). If no identifiers are provided, returns all photos in the library."
    )
    var identifiers: [String] = []

    mutating func run() throws {
        try checkPhotosAccess()

        guard let photos = getPhotos(identifiers: identifiers, caseSensitive: caseSensitive) else {
            throw ValidationError("No photos found")
        }

        let jsonString = try photos.toJSONString()
        print(jsonString)
    }
}

struct Export: ParsableCommand {
    static let configuration = CommandConfiguration(
        abstract: "Export photos for given identifiers to a destination directory"
    )

    @Flag(name: .shortAndLong, help: "Case sensitive matching")
    var caseSensitive = false

    @Flag(name: .shortAndLong, help: "Always export original files (ignoring edits)")
    var originals = false

    @Option(name: .shortAndLong, help: "Destination directory for exported photos (defaults to current directory)")
    var destination: String?

    @Option(
        name: .shortAndLong,
        help: ArgumentHelp(
            "Re-render photos with their edits at full quality and save them in this format, like File > Export in Photos.app",
            discussion:
                "Without this option the image file already stored in the library is copied as is, which for edited photos is a compressed JPEG or HEIC. Rendering uses private Photos APIs."
        )
    )
    var format: RenderFormat?

    @Option(help: "JPEG quality from 0 to 1 (requires --format jpeg)")
    var quality: Double?

    @Option(help: "Bits per channel, 8 or 16 (requires --format tiff)")
    var bitDepth: Int?

    @Option(help: "Color profile of rendered photos (requires --format)")
    var colorProfile: RenderColorProfile?

    @Option(help: "Scale rendered photos down to fit this width in pixels (requires --format)")
    var maxWidth: Int?

    @Option(help: "Scale rendered photos down to fit this height in pixels (requires --format)")
    var maxHeight: Int?

    @Flag(help: "Write the title, caption, and keywords to rendered photos (requires --format)")
    var includeMetadata = false

    @Flag(help: "Keep location metadata in rendered photos (requires --format)")
    var includeLocation = false

    @Flag(
        help: ArgumentHelp(
            "Keep the transparency of rendered photos (requires --format png or tiff)",
            discussion:
                "Photos.app flattens transparent photos onto white when it exports them. This renders such photos twice, so it is slower."
        )
    )
    var preserveAlpha = false

    @Option(
        help: ArgumentHelp(
            "Flatten the transparency of rendered photos onto this color instead of white, as six hexadecimal digits like ff8800 (requires --format)",
            discussion:
                "The color goes underneath after the edits are applied, so it comes out exactly as given. This renders such photos twice, so it is slower."
        )
    )
    var background: BackgroundColor?

    @Argument(
        help:
            "Photo or album identifiers (UUIDs, filenames, album names, or photo paths)"
    )
    var identifiers: [String]

    func validate() throws {
        guard let format else {
            let renderOnlyOptionUsed =
                quality != nil || bitDepth != nil || colorProfile != nil || maxWidth != nil
                || maxHeight != nil || includeMetadata || includeLocation || preserveAlpha
                || background != nil
            if renderOnlyOptionUsed {
                throw ValidationError("Rendering options require --format")
            }
            return
        }

        if originals {
            throw ValidationError("--originals can't be combined with --format")
        }
        if let quality {
            guard format == .jpeg else {
                throw ValidationError("--quality requires --format jpeg")
            }
            guard (0...1).contains(quality) else {
                throw ValidationError("--quality must be between 0 and 1")
            }
        }
        if let bitDepth {
            guard format == .tiff else {
                throw ValidationError("--bit-depth requires --format tiff")
            }
            guard bitDepth == 8 || bitDepth == 16 else {
                throw ValidationError("--bit-depth must be 8 or 16")
            }
        }
        if preserveAlpha, format != .png, format != .tiff {
            throw ValidationError("--preserve-alpha requires --format png or tiff")
        }
        if preserveAlpha, background != nil {
            throw ValidationError("--preserve-alpha can't be combined with --background")
        }
        if let maxWidth, maxWidth < 1 {
            throw ValidationError("--max-width must be at least 1")
        }
        if let maxHeight, maxHeight < 1 {
            throw ValidationError("--max-height must be at least 1")
        }
    }

    /// Rendering options, nil when the stored image file should be copied instead
    private var renderOptions: RenderOptions? {
        guard let format else {
            return nil
        }

        return RenderOptions(
            format: format,
            quality: quality ?? 1.0,
            bitDepth: bitDepth ?? 8,
            colorProfile: colorProfile ?? .original,
            maxWidth: maxWidth,
            maxHeight: maxHeight,
            includeMetadata: includeMetadata,
            includeLocation: includeLocation,
            preserveAlpha: preserveAlpha,
            background: background
        )
    }

    mutating func run() throws {
        try checkPhotosAccess()

        let destinationPath = destination ?? FileManager.default.currentDirectoryPath
        let expandedPath = NSString(string: destinationPath).expandingTildeInPath
        let destinationURL = URL(fileURLWithPath: expandedPath)

        let exportedURLs: [URL]
        do {
            exportedURLs = try exportPhotos(
                identifiers: identifiers,
                destination: destinationURL,
                caseSensitive: caseSensitive,
                originals: originals,
                renderOptions: renderOptions
            )
        } catch {
            throw ValidationError(error.localizedDescription)
        }

        let exportedPaths = exportedURLs.map { $0.path }
        let jsonData = try JSONSerialization.data(
            withJSONObject: exportedPaths, options: [.prettyPrinted, .withoutEscapingSlashes])

        if let jsonString = String(data: jsonData, encoding: .utf8) {
            print(jsonString)
        }
    }
}
