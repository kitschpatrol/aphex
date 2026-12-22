import ArgumentParser
import CoreLocation
import Foundation
import ImageIO
import Photos

// Re-renders a photo's edits at full quality, the way Photos.app does for File > Export.
//
// Public PhotoKit only ever hands back the compressed image that Photos stored when the edit was
// saved. The Photos.app export sheet instead rebuilds the edit ("composition") from the original
// image plus the adjustment data and renders it again. This file reproduces that path with the
// same private classes Photos.app uses (see `IPXAssetRenderingExporter` in the Photos binary):
//
//   1. `PHAsset.requestContentEditingInput` for the original image and its adjustment data.
//   2. `PESerializationUtility` (PhotosUIEdit) to turn that into a `NUComposition`.
//   3. `PICompositionExporter` (PhotoImaging) to render the composition to a file.
//
// Everything private is looked up at runtime, so a macOS release that moves or renames these
// classes produces a `RenderError.unavailable` instead of a launch failure.

// MARK: - Options

enum RenderFormat: String, CaseIterable, ExpressibleByArgument {
  case jpeg
  case png
  case tiff
  case heic

  var uniformTypeIdentifier: String {
    switch self {
    case .jpeg: return "public.jpeg"
    case .png: return "public.png"
    case .tiff: return "public.tiff"
    case .heic: return "public.heic"
    }
  }
}

/// Mirrors the "Color Profile" menu of the Photos.app export sheet
enum RenderColorProfile: String, CaseIterable, ExpressibleByArgument {
  /// Keep the color space the edit renders in (usually that of the original image)
  case original
  /// Display P3 pixels tagged with Apple's backwards compatible "sharing" profile
  case mostCompatible = "most-compatible"
  case displayP3 = "display-p3"
  case srgb
  case adobeRGB = "adobe-rgb"
}

struct RenderOptions {
  var format: RenderFormat
  /// JPEG compression quality from 0 to 1. The Photos.app export sheet uses 0.25, 0.5, 0.75 and 1.
  var quality: Double = 1.0
  /// Bits per channel, only applies to TIFF
  var bitDepth: Int = 8
  var colorProfile: RenderColorProfile = .original
  /// Scale down to fit, never up. `nil` leaves that dimension unconstrained.
  var maxWidth: Int?
  var maxHeight: Int?
  /// Write the title, caption and keywords from the library into the file
  var includeMetadata = false
  /// Keep location metadata in the file
  var includeLocation = false
  /// Keep the transparency of photos that have any, instead of flattening it onto white the way
  /// Photos.app does. Only PNG and TIFF can hold it.
  var preserveAlpha = false
  /// Flatten the transparency of photos that have any onto this color instead of white
  var background: BackgroundColor?
}

/// An opaque sRGB color, parsed from six hexadecimal digits such as `ff8800`
struct BackgroundColor: ExpressibleByArgument {
  let red: Double
  let green: Double
  let blue: Double

  init?(argument: String) {
    let digits = argument.hasPrefix("#") ? String(argument.dropFirst()) : argument
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else {
      return nil
    }
    red = Double((value >> 16) & 0xff) / 255
    green = Double((value >> 8) & 0xff) / 255
    blue = Double(value & 0xff) / 255
  }
}

enum RenderError: LocalizedError {
  case unavailable(String)
  case contentEditingInputFailed(String)
  case compositionFailed(String)
  case exportFailed(String)
  case timedOut(TimeInterval)

  var errorDescription: String? {
    switch self {
    case .unavailable(let detail):
      return
        "Rendering is not available on this version of macOS, a private Photos API is missing: \(detail)"
    case .contentEditingInputFailed(let detail):
      return "Could not load the original image and its edits: \(detail)"
    case .compositionFailed(let detail):
      return "Could not rebuild the photo's edits: \(detail)"
    case .exportFailed(let detail):
      return "Rendering failed: \(detail)"
    case .timedOut(let seconds):
      return "Rendering timed out after \(Int(seconds)) seconds"
    }
  }
}

// MARK: - Private API access

enum PrivateAPI {
  private static let frameworks = ["PhotoImaging", "NeutrinoCore", "PhotosUIEdit", "PhotosFormats"]

  /// Private frameworks are not linked, so load them on first use
  private static let loadResult: Result<Void, RenderError> = {
    for framework in frameworks {
      let path = "/System/Library/PrivateFrameworks/\(framework).framework/\(framework)"
      if dlopen(path, RTLD_NOW) == nil {
        let reason = dlerror().map { String(cString: $0) } ?? "unknown error"
        return .failure(.unavailable("could not load \(framework).framework (\(reason))"))
      }
    }
    return .success(())
  }()

  static func load() throws {
    try loadResult.get()
  }

  static func classNamed(_ name: String) throws -> AnyClass {
    try load()
    guard let found = NSClassFromString(name) else {
      throw RenderError.unavailable("class \(name) not found")
    }
    return found
  }

  /// Look up a method's implementation so it can be called with a typed C signature.
  /// Works for class methods too when `target` is the class object.
  static func implementation<Signature>(
    _ selectorName: String, on target: AnyObject, as signature: Signature.Type
  ) throws -> (function: Signature, selector: Selector) {
    let selector = NSSelectorFromString(selectorName)
    guard target.responds(to: selector), let method = target.method(for: selector) else {
      throw RenderError.unavailable("\(type(of: target)) does not respond to \(selectorName)")
    }
    return (unsafeBitCast(method, to: signature), selector)
  }

  /// Call a method that takes no arguments and returns an object, on an instance or a class
  static func object(_ selectorName: String, on target: AnyObject) throws -> AnyObject? {
    typealias Signature = @convention(c) (AnyObject, Selector) -> AnyObject?
    let (function, selector) = try implementation(selectorName, on: target, as: Signature.self)
    return function(target, selector)
  }

  /// Call a setter that takes a single object, which may be nil
  static func set(_ selectorName: String, on target: AnyObject, to value: AnyObject?) throws {
    typealias Signature = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
    let (function, selector) = try implementation(selectorName, on: target, as: Signature.self)
    function(target, selector, value)
  }

  static func set(_ selectorName: String, on target: AnyObject, to value: Bool) throws {
    typealias Signature = @convention(c) (AnyObject, Selector, Bool) -> Void
    let (function, selector) = try implementation(selectorName, on: target, as: Signature.self)
    function(target, selector, value)
  }

  static func set(_ selectorName: String, on target: AnyObject, to value: Int) throws {
    typealias Signature = @convention(c) (AnyObject, Selector, Int) -> Void
    let (function, selector) = try implementation(selectorName, on: target, as: Signature.self)
    function(target, selector, value)
  }

  static func set(_ selectorName: String, on target: AnyObject, to value: Double) throws {
    typealias Signature = @convention(c) (AnyObject, Selector, Double) -> Void
    let (function, selector) = try implementation(selectorName, on: target, as: Signature.self)
    function(target, selector, value)
  }

  /// `[[cls alloc] init]`
  static func instantiate(_ className: String) throws -> NSObject {
    guard let objectClass = try classNamed(className) as? NSObject.Type else {
      throw RenderError.unavailable("class \(className) is not an NSObject")
    }
    return objectClass.init()
  }
}

/// Private PhotoKit request options are optional extras, skip the ones this macOS doesn't have
private func setFlagIfSupported(_ selectorName: String, on target: AnyObject) {
  try? PrivateAPI.set(selectorName, on: target, to: true)
}

// MARK: - Rendering

/// Shared between the calling thread and the completion handlers of the asynchronous private APIs
private final class RenderState: @unchecked Sendable {
  private let lock = NSLock()
  private var storedResult: Result<Void, Error>?
  private var renderStarted = false
  private var abandoned = false

  var result: Result<Void, Error>? {
    lock.lock()
    defer { lock.unlock() }
    return storedResult
  }

  func finish(_ result: Result<Void, Error>) {
    lock.lock()
    defer { lock.unlock() }
    if storedResult == nil {
      storedResult = result
    }
  }

  /// Call before starting the render. False if the caller has stopped waiting, in which case the
  /// render must not start.
  func beginRender() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if abandoned {
      return false
    }
    renderStarted = true
    return true
  }

  /// Stop waiting for the result.
  ///
  /// - Returns: Whether a render is under way. The private APIs offer no way to stop one.
  func abandon() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    abandoned = true
    return renderStarted && storedResult == nil
  }
}

/// Tracks a render that timed out while it was running.
///
/// Such a render can't be stopped, and keeps working in the background. It uses the same global
/// renderer settings as any render started after it, and writes to stderr, so the process isn't
/// fit for further work and has to end. Ending it is also the only thing that stops the render.
enum AbandonedRender {
  /// Exit code of an interactive session that ended itself for this reason, after reporting the
  /// failed command. Tells whoever started the session that no later command was run, and that a
  /// new session is safe to start. 75 is the conventional code for a failure worth retrying.
  static let exitCode: Int32 = 75

  private static let lock = NSLock()
  nonisolated(unsafe) private static var running = false

  static var isRunning: Bool {
    lock.lock()
    defer { lock.unlock() }
    return running
  }

  fileprivate static func markRunning() {
    lock.lock()
    defer { lock.unlock() }
    running = true
  }
}

/// Carries Objective-C objects that aren't marked Sendable across a queue hop, for the cases
/// where only one thread at a time ever touches them
private struct UncheckedSendable<Value>: @unchecked Sendable {
  let value: Value
}

/// Whether the private APIs needed for rendering exist on this system
func checkRenderAvailability() throws {
  for className in [
    "PESerializationUtility", "PICompositionExporter", "PICompositionExporterImageOptions",
    "NUColorSpace", "NUFitScalePolicy", "NUImageExportFormatJPEG", "NUImageExportFormatPNG",
    "NUImageExportFormatTIFF", "NUImageExportFormatHEIF",
  ] {
    _ = try PrivateAPI.classNamed(className)
  }
}

/// Render a photo, including any edits made in Photos.app, to `destination`.
///
/// Blocks until the render finishes. Safe to call from the main thread, which is kept servicing
/// its run loop because PhotoKit delivers the content editing input there.
func renderPhotoAsset(
  asset: PHAsset, destination: URL, options: RenderOptions, timeout: TimeInterval = 600
) throws {
  try checkRenderAvailability()

  let state = RenderState()
  let serializationUtility: AnyClass = try PrivateAPI.classNamed("PESerializationUtility")

  typealias IsSupportedSignature = @convention(c) (AnyObject, Selector, AnyObject) -> Bool
  let isSupported = try PrivateAPI.implementation(
    "adjustmentDataIsSupported:", on: serializationUtility, as: IsSupportedSignature.self)

  let requestOptions = PHContentEditingInputRequestOptions()
  requestOptions.isNetworkAccessAllowed = true
  // Returning true hands us the original image plus the adjustments to re-render. Returning false,
  // as happens for edits made by third-party editors, hands us the already rendered image instead.
  requestOptions.canHandleAdjustmentData = { adjustmentData in
    isSupported.function(serializationUtility, isSupported.selector, adjustmentData)
  }
  setFlagIfSupported("setForceReturnFullLivePhoto:", on: requestOptions)
  setFlagIfSupported("setSkipDisplaySizeImage:", on: requestOptions)

  let requestID = asset.requestContentEditingInput(with: requestOptions) { input, info in
    do {
      guard let input else {
        let error = info[PHContentEditingInputErrorKey] as? Error
        throw RenderError.contentEditingInputFailed(
          error?.localizedDescription ?? "no content editing input was returned")
      }

      let controller = try makeCompositionController(from: input, using: serializationUtility)
      let work = UncheckedSendable(value: (controller: controller, input: input, asset: asset))

      // The caller may have timed out while the image was still loading
      guard state.beginRender() else {
        return
      }

      // Exports block until they finish, and this handler runs on the main thread
      DispatchQueue.global(qos: .userInitiated).async {
        state.finish(
          Result {
            try render(
              controller: work.value.controller, input: work.value.input,
              asset: work.value.asset, destination: destination, options: options)
          })
      }
    } catch {
      state.finish(.failure(error))
    }
  }

  let deadline = Date(timeIntervalSinceNow: timeout)
  while state.result == nil {
    if Date() > deadline {
      // Stops the image from loading. A render that has already started carries on.
      asset.cancelContentEditingInputRequest(requestID)
      if state.abandon() {
        AbandonedRender.markRunning()
      }
      throw RenderError.timedOut(timeout)
    }
    // The run loop returns immediately when it has nothing to wait on, so sleep in that case
    let waitedInRunLoop =
      Thread.isMainThread
      && RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
    if !waitedInRunLoop {
      Thread.sleep(forTimeInterval: 0.02)
    }
  }

  try state.result?.get()

  // Photos.app stamps exported files with the date the photo was taken
  if let creationDate = asset.creationDate {
    try? FileManager.default.setAttributes(
      [.creationDate: creationDate], ofItemAtPath: destination.path)
  }
}

private func render(
  controller: AnyObject, input: PHContentEditingInput, asset: PHAsset, destination: URL,
  options: RenderOptions
) throws {
  let exportOptions = try makeExportOptions(for: asset, options: options)

  // Transparency only needs special handling if it is to be kept, or flattened onto a color other
  // than the white the renderer uses
  if options.preserveAlpha || options.background != nil,
    let sourceURL = input.fullSizeImageURL, imageHasAlphaChannel(at: sourceURL)
  {
    let rendered = try renderPreservingAlpha(
      controller: controller, sourceURL: sourceURL, asset: asset, options: options,
      destination: destination)
    if rendered {
      return
    }
  }

  try exportAndWait(
    composition: try composition(of: controller), to: destination, options: exportOptions)
}

/// The composition is the edit itself: a source image plus the adjustments made to it.
/// The controller around it is what allows changing either.
func composition(of controller: AnyObject) throws -> AnyObject {
  guard let composition = try PrivateAPI.object("composition", on: controller) else {
    throw RenderError.compositionFailed("the composition controller has no composition")
  }
  return composition
}

private func makeCompositionController(
  from input: PHContentEditingInput, using serializationUtility: AnyClass
) throws -> AnyObject {
  typealias Signature =
    @convention(c) (
      AnyObject, Selector, AnyObject, Bool, AutoreleasingUnsafeMutablePointer<NSError?>?
    ) -> AnyObject?
  let makeController = try PrivateAPI.implementation(
    "compositionControllerForContentEditingInput:asShot:error:", on: serializationUtility,
    as: Signature.self)

  var error: NSError?
  guard
    let controller = makeController.function(
      serializationUtility, makeController.selector, input, false, &error)
  else {
    throw RenderError.compositionFailed(error?.localizedDescription ?? "unknown error")
  }

  return controller
}

func makeExportOptions(for asset: PHAsset, options: RenderOptions) throws -> AnyObject {
  let exportOptions = try PrivateAPI.instantiate("PICompositionExporterImageOptions")
  let colorSpaceClass: AnyClass = try PrivateAPI.classNamed("NUColorSpace")

  // The color space defaults to Display P3, so "original" has to be set to nil explicitly
  let colorSpace: AnyObject?
  switch options.colorProfile {
  case .original:
    colorSpace = nil
    try PrivateAPI.set("setEnableHDR:", on: exportOptions, to: true)
  case .mostCompatible:
    colorSpace = try PrivateAPI.object("displayP3ColorSpace", on: colorSpaceClass)
    try PrivateAPI.set("setOptimizeForSharing:", on: exportOptions, to: true)
  case .displayP3:
    colorSpace = try PrivateAPI.object("displayP3ColorSpace", on: colorSpaceClass)
  case .srgb:
    colorSpace = try PrivateAPI.object("sRGBColorSpace", on: colorSpaceClass)
  case .adobeRGB:
    colorSpace = try PrivateAPI.object("adobeRGBColorSpace", on: colorSpaceClass)
  }
  try PrivateAPI.set("setColorSpace:", on: exportOptions, to: colorSpace)

  if let scalePolicy = try makeScalePolicy(options: options) {
    try PrivateAPI.set("setScalePolicy:", on: exportOptions, to: scalePolicy)
  }

  try PrivateAPI.set(
    "setImageExportFormat:", on: exportOptions, to: try makeExportFormat(options: options))

  let metadataProcessor = makeMetadataProcessor(for: asset, options: options)
  try PrivateAPI.set(
    "setMetadataProcessor:", on: exportOptions,
    to: unsafeBitCast(metadataProcessor, to: AnyObject.self))

  return exportOptions
}

private func makeExportFormat(options: RenderOptions) throws -> AnyObject {
  switch options.format {
  case .jpeg:
    let format = try PrivateAPI.instantiate("NUImageExportFormatJPEG")
    try PrivateAPI.set("setCompressionQuality:", on: format, to: options.quality)
    return format
  case .png:
    let format = try PrivateAPI.instantiate("NUImageExportFormatPNG")
    try PrivateAPI.set("setPreserveAlpha:", on: format, to: true)
    return format
  case .tiff:
    let format = try PrivateAPI.instantiate("NUImageExportFormatTIFF")
    // Pixel type 0 is 8 bits per channel, 1 is 16
    try PrivateAPI.set("setPixelType:", on: format, to: options.bitDepth == 16 ? 1 : 0)
    if options.preserveAlpha {
      try PrivateAPI.set("setPreserveAlpha:", on: format, to: true)
    }
    return format
  case .heic:
    return try PrivateAPI.instantiate("NUImageExportFormatHEIF")
  }
}

private func makeScalePolicy(options: RenderOptions) throws -> AnyObject? {
  guard options.maxWidth != nil || options.maxHeight != nil else {
    return nil
  }

  // Photos.app uses 10000 for the unconstrained dimension, use a bound no real image reaches
  let unconstrained = 1_000_000
  let width = options.maxWidth ?? unconstrained
  let height = options.maxHeight ?? unconstrained

  // The argument is an `NUPixelSize`, a C struct of two 64-bit integers. Swift structs can't
  // appear in a C signature, but arm64 passes that struct exactly like two integer arguments.
  typealias Signature = @convention(c) (AnyObject, Selector, Int, Int) -> Unmanaged<AnyObject>?
  let policyClass: AnyClass = try PrivateAPI.classNamed("NUFitScalePolicy")
  guard let allocated = try PrivateAPI.object("alloc", on: policyClass) else {
    throw RenderError.unavailable("could not allocate NUFitScalePolicy")
  }
  let initializer = try PrivateAPI.implementation(
    "initWithTargetPixelSize:", on: allocated, as: Signature.self)

  return initializer.function(allocated, initializer.selector, width, height)?.takeRetainedValue()
}

/// Render a composition to a file and wait for it. Must not be called on the main thread.
func exportAndWait(composition: AnyObject, to destination: URL, options exportOptions: AnyObject)
  throws
{
  let state = RenderState()
  let done = DispatchSemaphore(value: 0)
  try export(composition: composition, to: destination, options: exportOptions) { result in
    state.finish(result)
    done.signal()
  }
  done.wait()
  try state.result?.get()
}

private func export(
  composition: AnyObject, to destination: URL, options exportOptions: AnyObject,
  completion: @escaping @Sendable (Result<Void, Error>) -> Void
) throws {
  let exporter = try PrivateAPI.instantiate("PICompositionExporter")

  typealias CompletionBlock = @convention(block) (AnyObject?) -> Void
  typealias ExportSignature =
    @convention(c) (
      AnyObject, Selector, NSURL, AnyObject, AnyObject, CompletionBlock
    ) -> Void
  let exportImage = try PrivateAPI.implementation(
    "exportImageToURL:composition:options:completion:", on: exporter, as: ExportSignature.self)

  let completionBlock: CompletionBlock = { response in
    // Keep the exporter alive until it calls back
    _ = exporter

    // The response is an NUResponse, `result:` returns nil and sets the error on failure
    typealias ResultSignature =
      @convention(c) (
        AnyObject, Selector, AutoreleasingUnsafeMutablePointer<NSError?>?
      ) -> AnyObject?

    guard let response else {
      completion(.failure(RenderError.exportFailed("no response from the exporter")))
      return
    }

    do {
      let getResult = try PrivateAPI.implementation(
        "result:", on: response, as: ResultSignature.self)
      var error: NSError?
      if getResult.function(response, getResult.selector, &error) != nil {
        completion(.success(()))
      } else {
        completion(
          .failure(RenderError.exportFailed(error?.localizedDescription ?? "unknown error")))
      }
    } catch {
      completion(.failure(error))
    }
  }

  exportImage.function(
    exporter, exportImage.selector, destination as NSURL, composition, exportOptions,
    completionBlock)
}

/// System frameworks print diagnostics straight to stderr while rendering, for example when a
/// hardware encoder is missing. Callers treat anything on stderr as a failure, so keep it quiet.
func withStandardErrorSilenced<T>(_ body: () throws -> T) rethrows -> T {
  fflush(stderr)
  let saved = dup(STDERR_FILENO)
  let null = open("/dev/null", O_WRONLY)
  guard saved >= 0, null >= 0 else {
    if saved >= 0 { close(saved) }
    if null >= 0 { close(null) }
    return try body()
  }
  dup2(null, STDERR_FILENO)
  close(null)
  defer {
    fflush(stderr)
    dup2(saved, STDERR_FILENO)
    close(saved)
  }
  return try body()
}

// MARK: - Metadata

/// Builds the block the exporter calls with the image properties it is about to write.
///
/// Follows what Photos.app does: capture dates always come from the library, location is removed
/// unless asked for, and the title, caption and keywords are only written when asked for.
private func makeMetadataProcessor(for asset: PHAsset, options: RenderOptions)
  -> @convention(block) (NSDictionary?) -> NSDictionary?
{
  let libraryMetadata = LibraryMetadata(asset: asset, includeDescriptions: options.includeMetadata)
  let includeLocation = options.includeLocation
  let includeMetadata = options.includeMetadata

  return { properties in
    guard let properties else {
      return nil
    }

    let updated = NSMutableDictionary(dictionary: properties)
    let gpsKey = kCGImagePropertyGPSDictionary as String

    if includeLocation {
      // Prefer the library's location, which the user may have corrected, over the file's
      let existing = updated[gpsKey] as? NSDictionary
      let coordinateKeys = [
        kCGImagePropertyGPSLongitude, kCGImagePropertyGPSLatitude,
        kCGImagePropertyGPSLatitudeRef, kCGImagePropertyGPSLongitudeRef,
      ]
      let matchesLibrary = coordinateKeys.allSatisfy { key in
        guard let libraryValue = libraryMetadata.gps?[key], let fileValue = existing?[key] else {
          return false
        }
        return (libraryValue as AnyObject).isEqual(fileValue)
      }
      if !matchesLibrary {
        if let gps = libraryMetadata.gps {
          updated[gpsKey] = gps
        } else {
          updated.removeObject(forKey: gpsKey)
        }
      }
    } else {
      // A null value tells ImageIO to drop the dictionary carried over from the original
      updated[gpsKey] = NSNull()
    }

    if includeMetadata {
      merge(libraryMetadata.iptc, into: updated, key: kCGImagePropertyIPTCDictionary as String)
    }
    merge(libraryMetadata.exif, into: updated, key: kCGImagePropertyExifDictionary as String)
    merge(libraryMetadata.tiff, into: updated, key: kCGImagePropertyTIFFDictionary as String)

    return updated
  }
}

private func merge(_ additions: NSDictionary?, into properties: NSMutableDictionary, key: String) {
  guard let additions, additions.count > 0 else {
    return
  }
  let merged = NSMutableDictionary(dictionary: (properties[key] as? NSDictionary) ?? [:])
  merged.addEntries(from: additions as? [AnyHashable: Any] ?? [:])
  properties[key] = merged
}

/// Metadata Photos keeps in its library rather than in the image file, in ImageIO's dictionary
/// formats. Built with the same private builder Photos.app uses so the values are formatted
/// identically; anything unavailable is left out.
private struct LibraryMetadata: @unchecked Sendable {
  var exif: NSDictionary?
  var tiff: NSDictionary?
  var iptc: NSDictionary?
  var gps: NSDictionary?

  init(asset: PHAsset, includeDescriptions: Bool) {
    if let location = asset.location,
      let utilities = try? PrivateAPI.classNamed("PFSharingUtilities")
    {
      typealias Signature = @convention(c) (AnyObject, Selector, CLLocation) -> AnyObject?
      if let makeGPS = try? PrivateAPI.implementation(
        "gpsDictionaryForLocation:", on: utilities, as: Signature.self)
      {
        gps = makeGPS.function(utilities, makeGPS.selector, location) as? NSDictionary
      }
    }

    guard let builder = try? PrivateAPI.instantiate("PFImageMetadataBuilder") else {
      return
    }

    if let creationDate = asset.creationDate {
      let timeZone =
        (asset.privateValue(forKeyPath: "originalMetadataProperties.timeZone") as? TimeZone)
        ?? TimeZone.current
      typealias Signature = @convention(c) (AnyObject, Selector, NSDate, NSTimeZone) -> Void
      if let setCreationDate = try? PrivateAPI.implementation(
        "setCreationDate:timeZone:", on: builder, as: Signature.self)
      {
        setCreationDate.function(
          builder, setCreationDate.selector, creationDate as NSDate, timeZone as NSTimeZone)
      }
    }

    // Photos.app also writes the names of the people identified in the photo. They can't be read
    // here, because the Photos library daemon refuses to give people to other processes.
    if includeDescriptions {
      let title = asset.privateValue(forKeyPath: "descriptionProperties.title") as? NSString
      let caption =
        asset.privateValue(forKeyPath: "descriptionProperties.assetDescription") as? NSString
      let accessibilityDescription =
        asset.privateValue(forKeyPath: "descriptionProperties.accessibilityDescription")
        as? NSString
      let keywords =
        (asset.privateValue(forKeyPath: "keywordProperties.keywordTitles") as? NSSet)?.allObjects
        as NSArray?

      try? PrivateAPI.set("setTitle:", on: builder, to: title)
      try? PrivateAPI.set("setCaption:", on: builder, to: caption)
      try? PrivateAPI.set("setAccessibilityDescription:", on: builder, to: accessibilityDescription)
      try? PrivateAPI.set("setKeywords:", on: builder, to: keywords)
    }

    exif = (try? PrivateAPI.object("exifDictionary", on: builder)) as? NSDictionary
    tiff = (try? PrivateAPI.object("tiffDictionary", on: builder)) as? NSDictionary
    iptc = (try? PrivateAPI.object("iptcDictionary", on: builder)) as? NSDictionary
  }
}

extension PHAsset {
  /// Read a private property by key path, returning nil instead of raising if any part is missing
  fileprivate func privateValue(forKeyPath keyPath: String) -> Any? {
    var current: AnyObject = self
    for key in keyPath.split(separator: ".").map(String.init) {
      guard current.responds(to: NSSelectorFromString(key)),
        let next = (try? PrivateAPI.object(key, on: current)) ?? nil
      else {
        return nil
      }
      current = next
    }
    return current
  }
}
