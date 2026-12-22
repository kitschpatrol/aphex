import CoreImage
import Foundation
import ImageIO
import Photos

// Rendering a photo without losing its transparency.
//
// Photos.app flattens transparent images onto white, in the export sheet and everywhere else. Its
// renderer can be told not to, but that only shows a deeper problem: some of the adjustments are
// computed on colors that are still multiplied by their alpha, which shifts them wherever a pixel
// is partly transparent. The flattening happens after the adjustments, so it inherits the shift.
//
// So a transparent photo is rendered twice:
//
//   1. As is, with transparency left alone. Its colors are off but its alpha channel is exact,
//      and has followed any crop or rotation.
//   2. Over a copy of the original that has had its alpha channel removed. Its colors are what
//      Photos.app would produce for an opaque photo.
//
// The result takes its colors from the second render and its alpha channel from the first. It can
// then be flattened onto any color, where the renderer itself only offers white or black.

/// Whether an image file has an alpha channel at all, without decoding it
func imageHasAlphaChannel(at url: URL) -> Bool {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
  else {
    return false
  }
  return properties[kCGImagePropertyHasAlpha] as? Bool ?? false
}

/// Render the edit in `controller` to `destination` with its transparency intact, or flattened
/// onto `options.background` if that is set.
///
/// Returns false without writing anything if the photo turns out to be fully opaque, for example
/// because the transparent part was cropped away. The caller should then render it normally.
func renderPreservingAlpha(
  controller: AnyObject, sourceURL: URL, asset: PHAsset, options: RenderOptions, destination: URL
) throws -> Bool {
  let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(
    "com.kitschpatrol.aphex.alpha.\(UUID().uuidString)")
  try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: scratch) }

  // The two renders are intermediates, so keep them lossless whatever the final format is
  var intermediateOptions = options
  if options.format != .tiff {
    intermediateOptions.format = .png
  }
  intermediateOptions.preserveAlpha = true
  let fileExtension = intermediateOptions.format == .tiff ? "tiff" : "png"
  let exportOptions = try makeExportOptions(for: asset, options: intermediateOptions)

  // 1. The alpha channel
  let alphaURL = scratch.appendingPathComponent("alpha.\(fileExtension)")
  try withTransparentRendering {
    try exportAndWait(
      composition: try composition(of: controller), to: alphaURL, options: exportOptions)
  }
  let alpha = try loadImage(at: alphaURL)
  if isOpaque(alpha.image) {
    return false
  }

  // 2. The colors
  let opaqueSourceURL = scratch.appendingPathComponent("source.tiff")
  try writeOpaqueCopy(of: sourceURL, to: opaqueSourceURL)
  try replaceSource(of: controller, with: opaqueSourceURL)
  let colorURL = scratch.appendingPathComponent("color.\(fileExtension)")
  try exportAndWait(
    composition: try composition(of: controller), to: colorURL, options: exportOptions)
  let color = try loadImage(at: colorURL)

  // 3. Both together
  guard color.image.extent == alpha.image.extent else {
    throw RenderError.exportFailed(
      "the color and alpha renders differ in size, \(color.image.extent.size) and \(alpha.image.extent.size)"
    )
  }
  // Without a background this leaves the colors as they are and attaches the alpha channel
  let background = options.background.map { backgroundImage($0, in: color.colorSpace) }
  let merged = color.image.applyingFilter(
    "CIBlendWithAlphaMask",
    parameters: [
      kCIInputBackgroundImageKey: (background ?? CIImage(color: .clear)).cropped(
        to: color.image.extent),
      kCIInputMaskImageKey: alpha.image,
    ])

  let bitmap = try makeBitmap(
    from: merged, sixteenBit: options.format == .tiff && options.bitDepth == 16,
    keepAlpha: background == nil, colorSpace: color.colorSpace)
  // Carrying the metadata over keeps what the color render was given
  try write(
    bitmap, to: destination, format: options.format, metadata: color.metadata,
    resolution: color.resolution, quality: options.format == .jpeg ? options.quality : nil)

  return true
}

/// A solid color for the raw, unmanaged context: the sRGB color the user asked for, expressed in
/// the numbers of the color space the output is in
private func backgroundImage(_ color: BackgroundColor, in colorSpace: CGColorSpace) -> CIImage {
  let srgb = CGColor(
    colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
    components: [color.red, color.green, color.blue, 1])
  let converted = srgb?.converted(to: colorSpace, intent: .relativeColorimetric, options: nil)
  guard colorSpace.model == .rgb, let components = converted?.components, components.count >= 3
  else {
    return CIImage(color: CIColor(red: color.red, green: color.green, blue: color.blue))
  }
  return CIImage(color: CIColor(red: components[0], green: components[1], blue: components[2]))
}

// MARK: - Private API

/// The renderer composites transparency onto white unless this process-wide setting is off
private func withTransparentRendering(_ body: () throws -> Void) throws {
  typealias Getter = @convention(c) (AnyObject, Selector) -> Bool
  let settings = try transparencySettings()
  let isOpaque = try PrivateAPI.implementation(
    "renderTransparencyOpaque", on: settings, as: Getter.self)

  let previous = isOpaque.function(settings, isOpaque.selector)
  try PrivateAPI.set("setRenderTransparencyOpaque:", on: settings, to: false)
  defer { try? PrivateAPI.set("setRenderTransparencyOpaque:", on: settings, to: previous) }

  try body()
}

/// What holds the transparency setting: the `NUGlobalSettings` class itself on macOS 15, and the
/// one instance of it that the whole process shares on macOS 27
private func transparencySettings() throws -> AnyObject {
  let settingsClass: AnyClass = try PrivateAPI.classNamed("NUGlobalSettings")
  if class_getClassMethod(settingsClass, NSSelectorFromString("renderTransparencyOpaque")) != nil {
    return settingsClass
  }

  guard let shared = try PrivateAPI.object("globalSettings", on: settingsClass) else {
    throw RenderError.unavailable("NUGlobalSettings has no global settings")
  }
  return shared
}

/// Point the edit at a different source image, keeping its adjustments
private func replaceSource(of controller: AnyObject, with url: URL) throws {
  typealias MakeSource = @convention(c) (AnyObject, Selector, NSURL, NSString, Bool) -> AnyObject?
  typealias GetMediaType = @convention(c) (AnyObject, Selector) -> Int
  typealias SetSource = @convention(c) (AnyObject, Selector, AnyObject, Int) -> Void

  let helper: AnyClass = try PrivateAPI.classNamed("PIPhotoEditHelper")
  let makeSource = try PrivateAPI.implementation(
    "imageSourceWithURL:type:useEmbeddedPreview:", on: helper, as: MakeSource.self)
  let getMediaType = try PrivateAPI.implementation(
    "mediaType", on: controller, as: GetMediaType.self)
  let setSource = try PrivateAPI.implementation(
    "setSource:mediaType:", on: controller, as: SetSource.self)

  guard
    let source = makeSource.function(
      helper, makeSource.selector, url as NSURL, "public.tiff", false)
  else {
    throw RenderError.compositionFailed("could not use \(url.lastPathComponent) as a source image")
  }
  setSource.function(
    controller, setSource.selector, source, getMediaType.function(controller, getMediaType.selector)
  )
}

// MARK: - Pixels

/// Core Image without color management, so that pixel values pass through exactly as stored.
/// `CIContext` is documented as thread safe, it just isn't marked as such for Swift.
nonisolated(unsafe) private let rawContext = CIContext(options: [
  .workingColorSpace: NSNull(),
  .outputColorSpace: NSNull(),
  .workingFormat: CIFormat.RGBAf,
])

private struct LoadedImage {
  let image: CIImage
  let colorSpace: CGColorSpace
  let metadata: CGImageMetadata?
  /// Pixels per inch, which ImageIO keeps apart from the rest of the metadata
  let resolution: [CFString: Any]
  let bitsPerComponent: Int
}

private func loadImage(at url: URL) throws -> LoadedImage {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else {
    throw RenderError.exportFailed("could not read \(url.lastPathComponent)")
  }

  return LoadedImage(
    image: CIImage(cgImage: image, options: [.colorSpace: NSNull()]),
    colorSpace: image.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB)!,
    metadata: CGImageSourceCopyMetadataAtIndex(source, 0, nil),
    resolution: (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:])
      .filter { $0.key == kCGImagePropertyDPIWidth || $0.key == kCGImagePropertyDPIHeight },
    bitsPerComponent: image.bitsPerComponent
  )
}

private func isOpaque(_ image: CIImage) -> Bool {
  let minimum = image.applyingFilter(
    "CIAreaMinimumAlpha", parameters: [kCIInputExtentKey: CIVector(cgRect: image.extent)])
  var pixel = [UInt8](repeating: 0, count: 4)
  rawContext.render(
    minimum, toBitmap: &pixel, rowBytes: 4, bounds: CGRect(x: 0, y: 0, width: 1, height: 1),
    format: .RGBA8, colorSpace: nil)
  return pixel[3] == 255
}

/// Write a copy of an image with the alpha channel removed and the colors left as they are.
/// TIFF, because it is lossless, quick to write, and holds 16 bits per channel.
private func writeOpaqueCopy(of sourceURL: URL, to destinationURL: URL) throws {
  let source = try loadImage(at: sourceURL)

  // Colors are stored multiplied by their alpha while in Core Image, undo that before dropping it
  let opaque = source.image.unpremultiplyingAlpha().settingAlphaOne(in: source.image.extent)
  let bitmap = try makeBitmap(
    from: opaque, sixteenBit: source.bitsPerComponent > 8, keepAlpha: false,
    colorSpace: source.colorSpace)

  // The renderer reads the orientation and the camera metadata from its source image, so the copy
  // has to carry everything the original does
  try write(
    bitmap, to: destinationURL, format: .tiff, metadata: source.metadata,
    resolution: source.resolution, quality: nil)
}

/// Render to a bitmap whose alpha, if kept, is stored separately from the colors rather than
/// multiplied into them. That is how PNG and TIFF store it, and it avoids losing color precision
/// in nearly transparent pixels.
private func makeBitmap(
  from image: CIImage, sixteenBit: Bool, keepAlpha: Bool, colorSpace: CGColorSpace
) throws -> CGImage {
  let width = Int(image.extent.width)
  let height = Int(image.extent.height)
  let bytesPerRow = width * (sixteenBit ? 8 : 4)

  guard let data = CFDataCreateMutable(nil, bytesPerRow * height) else {
    throw RenderError.exportFailed("could not allocate a \(width) by \(height) bitmap")
  }
  CFDataSetLength(data, bytesPerRow * height)

  let destination = CIRenderDestination(
    bitmapData: CFDataGetMutableBytePtr(data), width: width, height: height,
    bytesPerRow: bytesPerRow, format: sixteenBit ? .RGBA16 : .RGBA8)
  destination.alphaMode = keepAlpha ? .unpremultiplied : .none
  destination.colorSpace = nil

  let positioned = image.transformed(
    by: CGAffineTransform(translationX: -image.extent.origin.x, y: -image.extent.origin.y))
  try rawContext.startTask(toRender: positioned, to: destination).waitUntilCompleted()

  let alphaInfo: CGImageAlphaInfo = keepAlpha ? .last : .noneSkipLast
  let byteOrder: CGBitmapInfo = sixteenBit ? .byteOrder16Little : []
  guard let provider = CGDataProvider(data: data),
    // Core Image only produces RGB, so a grayscale or CMYK profile can't describe the result
    let bitmap = CGImage(
      width: width, height: height, bitsPerComponent: sixteenBit ? 16 : 8,
      bitsPerPixel: sixteenBit ? 64 : 32, bytesPerRow: bytesPerRow,
      space: colorSpace.model == .rgb ? colorSpace : CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGBitmapInfo(rawValue: alphaInfo.rawValue).union(byteOrder), provider: provider,
      decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  else {
    throw RenderError.exportFailed("could not create a \(width) by \(height) bitmap")
  }

  return bitmap
}

private func write(
  _ image: CGImage, to url: URL, format: RenderFormat, metadata: CGImageMetadata?,
  resolution: [CFString: Any], quality: Double?
) throws {
  guard
    let destination = CGImageDestinationCreateWithURL(
      url as CFURL, format.uniformTypeIdentifier as CFString, 1, nil)
  else {
    throw RenderError.exportFailed("could not create \(url.lastPathComponent)")
  }

  var options = resolution
  if let quality {
    options[kCGImageDestinationLossyCompressionQuality] = quality
  }
  CGImageDestinationAddImageAndMetadata(destination, image, metadata, options as CFDictionary)
  guard CGImageDestinationFinalize(destination) else {
    throw RenderError.exportFailed("could not write \(url.lastPathComponent)")
  }
}
