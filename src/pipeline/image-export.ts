import type { PartialDeep } from 'type-fest'
import { isNonEmptyStringAndNotWhitespace } from '@sindresorhus/is'
import fse from 'fs-extra'
import { slug as githubSlug } from 'github-slugger'
import path from 'node:path'
import type { AlbumInfo, PhotoInfo } from '../aphex-swift/cli-bridge'
import type { ImageMimeType } from '../utilities/image/mime'
import type { ExportViaAppleScriptGuiOptions } from './engines/applescript-gui'
import type { ExportViaSwiftRenderOptions } from './engines/swift-render'
import { resolveIdentifiers, resolvePhotoIdentifier } from '../aphex-swift/identifiers'
import { mergeDefaults } from '../utilities/defaults'
import { ensureDirectoryExists, normalizeExtension } from '../utilities/file'
import { assertSingleElement } from '../utilities/general'
import { hasAlpha } from '../utilities/image/image'
import { lookupImageMimeType } from '../utilities/image/mime'
import { log } from '../utilities/log'
import { exportViaAppleScript } from './engines/applescript'
import {
	exportViaAppleScriptGui,
	getAppleScriptGuiOptionsForRender,
} from './engines/applescript-gui'
import { exportViaFileSystem } from './engines/file-system'
import { exportViaSwiftPhotoKit } from './engines/swift-photokit'
import { assertValidSwiftRenderOptions, exportViaSwiftRender } from './engines/swift-render'

/**
 * A way of getting an image file out of the Photos.app library.
 *
 * - `swift-render` renders the original image and its edits again, with the
 *   private frameworks Photos.app uses. Same result as File → Export.
 * - `photos-gui` drives the Photos.app export sheet through AppleScript GUI
 *   automation. Same result, but slow, and it takes over the screen.
 * - `swift-photokit` asks PhotoKit for the image stored in the library: the
 *   untouched original, or for an edited photo, a compressed JPEG or HEIC.
 * - `file-system` copies that same stored image straight out of the library
 *   folder.
 * - `applescript` uses the `export` command of the Photos.app AppleScript
 *   dictionary, which gives a JPEG.
 */
export type ExportEngine =
	'applescript' | 'file-system' | 'photos-gui' | 'swift-photokit' | 'swift-render'

/**
 * Either one engine for every photo, or a map from image format to engine. With
 * a map, a photo in a format that has no entry fails to export.
 */
export type ExportEngineOptions = ExportEngine | Partial<Record<ImageMimeType, ExportEngine>>

export type ExportApplePhotoOptions = {
	/**
	 * Options for the `photos-gui` engine, named after the controls of the
	 * Photos.app export sheet.
	 */
	appleScriptGuiOptions: ExportViaAppleScriptGuiOptions
	/**
	 * Engine for photos that have been edited in Photos.app. A map is keyed by
	 * the format of the edited image stored in the library.
	 */
	engineEdited: ExportEngineOptions
	/**
	 * Engine for edited photos whose original has transparency.
	 */
	engineEditedAlpha: ExportEngineOptions
	/**
	 * Engine for photos without edits. A map is keyed by the format of the
	 * original.
	 */
	engineOriginal: ExportEngineOptions
	/**
	 * Engine for photos without edits that have transparency.
	 */
	engineOriginalAlpha: ExportEngineOptions
	/**
	 * Append the last eight characters of the photo's UUID to file names taken
	 * from its title or original file name, to keep photos that share a name
	 * apart. Turned on automatically when two photos in one export would collide.
	 * This is NOT the same as a content hash.
	 */
	fileNameAppendUuidFragment: boolean
	/**
	 * Lowercase file extensions, and spell them `.jpeg` and `.tiff`.
	 */
	fileNameNormalizeExtensions: boolean
	/**
	 * What to name exported files after, in order of preference: the photo's
	 * `title`, the original `fileName` without its extension, or the `uuid`. The
	 * first one the photo has is used.
	 */
	fileNamePrecedence: FileNameOptions[]
	/**
	 * Turn file names into lowercase, URL-friendly slugs.
	 */
	fileNameSluggify: boolean
	/**
	 * Options for the `swift-render` engine, which re-renders photos and their
	 * edits at full quality without automating the Photos.app GUI.
	 */
	swiftRenderOptions: ExportViaSwiftRenderOptions
}

export type ExportApplePhotoResult = {
	/**
	 * Whether the file falls short of what the options asked for. That happens
	 * when a render fails and the Photos.app GUI, which takes over, can't do the
	 * same: it flattens transparency onto white, and has fewer choices of JPEG
	 * quality and size. A sync exports such a photo again the next time.
	 */
	exportDegraded: boolean
	/**
	 * The engine that produced the file. Differs from the configured one if that
	 * failed and another took over.
	 */
	exportEngine: ExportEngine
	exportOptions: ExportApplePhotoOptions
	path: string
	photoInfo: PhotoInfo
}

export const defaultExportApplePhotoOptions: ExportApplePhotoOptions = {
	appleScriptGuiOptions: {
		colorProfile: 'sRGB',
		fileName: 'Use File Name',
		includeLocation: false,
		includeMetadata: false,
		jpegQuality: 'Maximum',
		maxSizeType: 'Dimension',
		// Pro Display XDR res is 6016x3384
		maxSizeValue: Number.MAX_SAFE_INTEGER,
		photoKind: 'PNG',
		photoSize: 'Full Size',
		sequentialPrefix: '',
		subfolderFormat: 'None',
		tiffBitDepth: 8,
	},
	// If a single engine is passed, it's used for all cases regardless of the
	// image's format.
	//
	// Edited photos are re-rendered from the original image and the edits, since
	// the edited file Photos.app keeps in the library is a compressed JPEG or
	// HEIC.
	// Swift-render produces the same pixels as photos-gui, without the GUI.
	engineEdited: 'swift-render',
	// Swift-render is the only engine that can keep the transparency of an
	// edited photo, see `swiftRenderOptions.preserveAlpha`. The edited file in
	// the library has none, and photos-gui flattens it onto white.
	engineEditedAlpha: 'swift-render',
	// This is tricky but important:
	// If an object mapping file formats to engines is passed, the image source
	// is lossless, and likely to end up as a PNG, then we can pass that to
	// swift-render instead to take care of resizing and color profile assignment
	// during export instead of processing, possibly saving quality. (But note
	// that the resulting PNG might be bigger than the original.)
	//
	// For compressed formats like JPEG, we want to keep them in that format,
	// which means swift-photokit is preferred in case there's a chance that they
	// won't need further processing.
	//
	// If an original image is found that doesn't match these mime types, it
	// will trigger an error.
	engineOriginal: {
		arw: 'swift-render',
		avif: 'swift-photokit',
		cr2: 'swift-render',
		cr3: 'swift-render',
		crw: 'swift-render',
		dng: 'swift-render',
		gif: 'swift-photokit',
		heic: 'swift-photokit',
		heif: 'swift-photokit',
		jpeg: 'swift-photokit',
		nef: 'swift-render',
		pef: 'swift-render',
		png: 'swift-render',
		psd: 'swift-render',
		tiff: 'swift-render',
		webp: 'swift-photokit',
	},
	// The file in the library has its transparency intact, so there's nothing to
	// gain from rendering it again. (Raw formats never have alpha.)
	engineOriginalAlpha: 'swift-photokit',
	fileNameAppendUuidFragment: false,
	fileNameNormalizeExtensions: true,
	fileNamePrecedence: ['title', 'fileName', 'uuid'],
	fileNameSluggify: true,
	// Lossless and in a known color space, so that later processing starts from
	// the best possible source. Same choices as `appleScriptGuiOptions` above.
	swiftRenderOptions: {
		background: undefined,
		bitDepth: 8,
		colorProfile: 'srgb',
		format: 'png',
		includeLocation: false,
		includeMetadata: false,
		maxHeight: undefined,
		maxWidth: undefined,
		// Photos.app would flatten transparency onto white
		preserveAlpha: true,
		quality: 1,
	},
}

/**
 * Basic export for a single photo, no processing or metadata continuity
 */
export async function exportApplePhoto(
	identifier: PhotoInfo | string,
	destinationDirectory: string,
	options?: ExportApplePhotoOptions,
): Promise<ExportApplePhotoResult> {
	const result = await exportApplePhotos(
		[await resolvePhotoIdentifier(identifier)],
		destinationDirectory,
		options,
	)
	assertSingleElement(result)
	return result[0]
}

/**
 * Export photos and albums from the Photos.app library to a directory, each
 * photo through the engine the options pick for it. No processing, metadata, or
 * sync.
 */
export async function exportApplePhotos(
	identifiers: Array<AlbumInfo | PhotoInfo | string>,
	destinationDirectory: string,
	options?: PartialDeep<ExportApplePhotoOptions>,
): Promise<ExportApplePhotoResult[]> {
	const resolvedOptions = mergeDefaults(options, defaultExportApplePhotoOptions)
	// A mistake in these would otherwise send every photo to the GUI fallback
	assertValidSwiftRenderOptions(resolvedOptions.swiftRenderOptions)
	const photoInfos = await resolveIdentifiers(identifiers)
	const exportedPhotos: ExportApplePhotoResult[] = []

	// TODO batch / album optimization...
	for (const photoInfo of photoInfos) {
		const {
			degraded,
			engine,
			path: exportedPath,
		} = await exportPhotoWithEngine(
			photoInfo,
			await getEngineForPhoto(photoInfo, resolvedOptions),
			resolvedOptions,
		)

		const exportedPhoto: ExportApplePhotoResult = {
			exportDegraded: degraded,
			exportEngine: engine,
			exportOptions: resolvedOptions,
			path: exportedPath,
			photoInfo,
		}

		// Normalize and move to final destination...
		const resolvedDestinationDirectory = await ensureDirectoryExists(destinationDirectory)
		const normalizedDestinationPath = getImagePathWithFileName(
			photoInfo,
			path.join(resolvedDestinationDirectory, path.basename(exportedPhoto.path)),
			resolvedOptions.fileNameSluggify,
			resolvedOptions.fileNameAppendUuidFragment,
			resolvedOptions.fileNameNormalizeExtensions,
			resolvedOptions.fileNamePrecedence,
		)

		await fse.rename(exportedPhoto.path, normalizedDestinationPath)

		// Clean up temp directory
		const tempDirectory = path.dirname(exportedPhoto.path)
		await fse.rm(tempDirectory, { force: true, recursive: true })

		exportedPhoto.path = normalizedDestinationPath
		exportedPhotos.push(exportedPhoto)
	}

	return exportedPhotos
}

/**
 * Returns the engine along with the path, since an engine can fall back to
 * another one, and whether that left the file short of what the options ask
 * for
 */
async function exportPhotoWithEngine(
	photoInfo: PhotoInfo,
	engine: ExportEngine,
	options: ExportApplePhotoOptions,
): Promise<{ degraded: boolean; engine: ExportEngine; path: string }> {
	switch (engine) {
		case 'applescript': {
			return { degraded: false, engine, path: await exportViaAppleScript(photoInfo.uuid) }
		}

		case 'file-system': {
			return { degraded: false, engine, path: await exportViaFileSystem(photoInfo) }
		}

		case 'photos-gui': {
			return {
				degraded: false,
				engine,
				path: await exportViaPhotosGui(photoInfo, options.appleScriptGuiOptions),
			}
		}

		case 'swift-photokit': {
			return { degraded: false, engine, path: await exportViaSwiftPhotoKit(photoInfo.uuid) }
		}

		case 'swift-render': {
			try {
				return {
					degraded: false,
					engine,
					path: await exportViaSwiftRender(photoInfo.uuid, options.swiftRenderOptions),
				}
			} catch (error) {
				return exportViaPhotosGuiInsteadOfRender(photoInfo, options, error)
			}
		}
	}
}

async function exportViaPhotosGui(
	photoInfo: PhotoInfo,
	guiOptions: PartialDeep<ExportViaAppleScriptGuiOptions>,
): Promise<string> {
	const [exportedPath] = await exportViaAppleScriptGui(photoInfo.uuid, guiOptions)

	if (exportedPath === undefined) {
		throw new Error(`Photos GUI export returned no files for photo "${photoInfo.uuid}"`)
	}

	// TODO necessary?
	// Copy relevant metadata from the original photo since photos-gui doesn't preserve it
	// await cloneTags(photoInfo.original.filePath, exportedPath, [
	// 	'credit',
	// 	'creator',
	// 	'preservedFileName',
	// ])
	return exportedPath
}

/**
 * Export a photo that failed to render through the Photos.app GUI instead.
 *
 * Rendering depends on private Photos APIs that a macOS update can break. The
 * export sheet drives the same renderer the slow way, so it is set up to match
 * the render options instead of `appleScriptGuiOptions`, which only supply the
 * settings that have no counterpart, like file naming.
 */
async function exportViaPhotosGuiInsteadOfRender(
	photoInfo: PhotoInfo,
	options: ExportApplePhotoOptions,
	renderError: unknown,
): Promise<{ degraded: boolean; engine: ExportEngine; path: string }> {
	const { exact, options: guiOptions } = getAppleScriptGuiOptionsForRender(
		options.swiftRenderOptions,
	)
	const flattened =
		rendersTransparency(options.swiftRenderOptions) && (await originalHasTransparency(photoInfo))

	const shortfall = [
		...(flattened ? ['its transparency is flattened onto white'] : []),
		...(exact ? [] : ['the size or JPEG quality is only approximate']),
	]
	log.warn(
		`Rendering photo "${photoInfo.title ?? photoInfo.uuid}" failed, falling back to the Photos.app GUI: ${renderError instanceof Error ? renderError.message : String(renderError)}${
			shortfall.length === 0
				? ''
				: ` The GUI can't match the render options: ${shortfall.join(', and ')}. The photo will be exported again on the next sync.`
		}`,
	)

	return {
		degraded: shortfall.length > 0,
		engine: 'photos-gui',
		path: await exportViaPhotosGui(photoInfo, {
			...options.appleScriptGuiOptions,
			...guiOptions,
		}),
	}
}

type FileNameOptions = 'fileName' | 'title' | 'uuid'

/**
 * Work out the path an exported photo should end up at: the directory and
 * extension of `filePath`, with a file name chosen by the first naming strategy
 * the photo has a value for.
 */
export function getImagePathWithFileName(
	photoInfo: PhotoInfo,
	filePath: string,
	sluggify = true,
	fileNameAppendUuidFragment = false,
	normalizeExtensions = true,
	namingStrategyPrecedence: FileNameOptions[] = ['title', 'fileName', 'uuid'],
): string {
	const normalizedPath = normalizeExtensions ? normalizeExtension(filePath) : filePath
	const basePath = path.dirname(normalizedPath)
	const extension = path.extname(normalizedPath)

	for (const option of namingStrategyPrecedence) {
		const fileName = getFileNameForStrategy(option, photoInfo, sluggify, fileNameAppendUuidFragment)

		if (fileName !== undefined) {
			return path.join(basePath, `${fileName}${extension}`)
		}
	}

	throw new Error("No valid filename option found, can't name image")
}

function getFileNameForStrategy(
	option: FileNameOptions,
	photoInfo: PhotoInfo,
	sluggify: boolean,
	fileNameAppendUuidFragment: boolean,
): string | undefined {
	switch (option) {
		case 'fileName': {
			const nameWithoutExtension = path.basename(
				photoInfo.original.fileName,
				path.extname(photoInfo.original.fileName),
			)
			const uuidFragment = fileNameAppendUuidFragment ? `-${photoInfo.uuid.slice(-8)}` : ''
			return sluggify
				? githubSlug(`${nameWithoutExtension}${uuidFragment}`)
				: `${nameWithoutExtension}${uuidFragment}`
		}

		case 'title': {
			if (isNonEmptyStringAndNotWhitespace(photoInfo.title)) {
				const title = sluggify ? githubSlug(photoInfo.title) : photoInfo.title
				const uuidFragment = fileNameAppendUuidFragment ? `-${photoInfo.uuid.slice(-8)}` : ''
				return sluggify ? githubSlug(`${title}${uuidFragment}`) : `${title}${uuidFragment}`
			}

			return undefined
		}

		case 'uuid': {
			// Don't append UUID fragment if the filename is already a UUID
			return sluggify ? githubSlug(photoInfo.uuid) : photoInfo.uuid
		}
	}
}

async function getEngineForPhoto(
	photoInfo: PhotoInfo,
	options: ExportApplePhotoOptions,
): Promise<ExportEngine> {
	const { engineEdited, engineEditedAlpha, engineOriginal, engineOriginalAlpha } = mergeDefaults(
		options,
		defaultExportApplePhotoOptions,
	)

	// Original only
	if (!photoInfo.edited) {
		// Checks for actual transparency, not just the presence of a channel
		const alpha = await hasAlpha(photoInfo.original.filePath)
		// TODO get MIME from contentType field?
		const type = lookupImageMimeType(photoInfo.original.filePath, true)
		const engine = alpha
			? typeof engineOriginalAlpha === 'string'
				? engineOriginalAlpha
				: engineOriginalAlpha[type]
			: typeof engineOriginal === 'string'
				? engineOriginal
				: engineOriginal[type]

		if (engine === undefined) {
			throw new Error(
				`No export engine found for original photo "${photoInfo.title}" of type "${type}"${
					alpha ? ' with alpha channel' : ''
				}`,
			)
		}

		return engine
	}

	// Has edits. The edited file in the library is always opaque, so whether the
	// photo has transparency has to come from the original
	const alpha = await originalHasTransparency(photoInfo)

	const type = lookupImageMimeType(photoInfo.edited.filePath, true)
	// TODO get MIME from contentType field?
	const engine = alpha
		? typeof engineEditedAlpha === 'string'
			? engineEditedAlpha
			: engineEditedAlpha[type]
		: typeof engineEdited === 'string'
			? engineEdited
			: engineEdited[type]

	if (alpha && (engine !== 'swift-render' || !rendersTransparency(options.swiftRenderOptions))) {
		log.warn(
			`Edited photo "${photoInfo.title ?? photoInfo.uuid}" has transparency, which the "${String(engine)}" engine will flatten onto white. Only swift-render can keep it, with "preserveAlpha" and a "png" or "tiff" format.`,
		)
	}

	if (engine === undefined) {
		throw new Error(
			`No export engine found for edited photo "${photoInfo.title}" of type "${type}"${
				alpha ? ' with alpha channel' : ''
			}`,
		)
	}

	return engine
}

/**
 * Whether a photo's original has transparency. An original that can't be
 * inspected, such as a camera raw format ImageMagick doesn't know, is taken to
 * have none, so that it doesn't stop the export.
 */
async function originalHasTransparency(photoInfo: PhotoInfo): Promise<boolean> {
	try {
		return await hasAlpha(photoInfo.original.filePath)
	} catch (error) {
		log.debug(
			`Could not check "${photoInfo.original.fileName}" for transparency, assuming it has none: ${error instanceof Error ? error.message : String(error)}`,
		)
		return false
	}
}

/**
 * Whether swift-render will deal with transparency itself, by keeping it or by
 * flattening it onto a chosen color, instead of leaving it to be flattened onto
 * white
 */
function rendersTransparency(options: ExportViaSwiftRenderOptions): boolean {
	return (
		options.background !== undefined ||
		(options.preserveAlpha && (options.format === 'png' || options.format === 'tiff'))
	)
}

/**
 * Export a single album to a folder Optionally sync the output directory with
 * the album, deleting any images that are no longer in the album Optionally
 * audit the album for duplicate titles Does NOT further process the images
 */
// export async function exportPhotoAlbum(
// 	identifier: string,
// 	exportDirectory: string,
// 	options?: Partial<ExportApplePhotoOptions>,
// 	processOptions?: Partial<ProcessImageOptions>,
// 	sync = false,
// 	audit = false,
// ): Promise<ExportedPhoto[]> {
// 	log.info(`Exporting from "${identifier}" to "${exportDirectory}"...`)

// 	const resolvedOptions = options
// 		? mergeDefaults(options, defaultExportApplePhotoOptions)
// 		: defaultExportApplePhotoOptions
// 	const resolvedProcessOptions = processOptions
// 		? mergeDefaults(processOptions, defaultProcessImageOptions)
// 		: undefined

// 	const exportedPhotos: ExportedPhoto[] = []

// 	await fse.ensureDir(exportDirectory)

// 	// Needed for the metadata provided in the function's return value, and
// 	// for identifying edited images in the "slow path" mixing engines

// 	const [albumInfo] = await aphexAlbumInfo(identifier)
// 	const albumPhotoInfo = await aphexPhotoInfo(identifier)
// 	const albumPhotoCount = albumPhotoInfo.length

// 	if (albumPhotoCount === 0) {
// 		throw new Error(`No photos found in album "${albumInfo.title}"`)
// 	}

// 	if (audit) {
// 		// Audit title uniqueness
// 		const titleSet = new Set<string>()
// 		for (const photoInfo of albumPhotoInfo) {
// 			if (photoInfo.title === undefined || photoInfo.title.trim() === '') {
// 				throw new Error(`Photo missing title in album "${albumInfo.title}"`)
// 			}

// 			if (titleSet.has(photoInfo.title)) {
// 				throw new Error(`Duplicate title "${photoInfo.title}" in album "${albumInfo.title}"`)
// 			}

// 			titleSet.add(photoInfo.title)
// 		}
// 	}

// 	if (sync) {
// 		// Get existing image metadata
// 		const existingFiles = await fse.readdir(exportDirectory)

// 		// Delete stale and non-images
// 		for (const filename of existingFiles) {
// 			const shouldKeep = await shouldKeepImage(
// 				filename,
// 				exportDirectory,
// 				albumPhotoInfo,
// 				resolvedOptions,
// 				resolvedProcessOptions,
// 			)

// 			if (shouldKeep) {
// 				// Existing image must be identical, so remove from the output schedule
// 				const { aphexMetadata } = await getTags(path.join(exportDirectory, filename))
// 				const albumImageInfo = albumPhotoInfo.find(
// 					({ uuid }) => uuid === aphexMetadata?.photoInfo.uuid,
// 				)
// 				albumPhotoInfo.splice(albumPhotoInfo.indexOf(albumImageInfo!), 1)
// 			} else {
// 				await fse.rm(path.join(exportDirectory, filename))
// 			}
// 		}

// 		log.info(
// 			`Exporting ${albumPhotoInfo.length} new or updated / ${albumPhotoCount} total photos in "${albumInfo.title}"`,
// 		)
// 	}

// 	// Allocate photos to engines, note nuances around per-type overrides
// 	const fileSystemExports: PhotoInfo[] = []
// 	const swiftPhotokitExports: PhotoInfo[] = []
// 	const photosGuiExports: PhotoInfo[] = []
// 	const enginelessExports: PhotoInfo[] = []

// 	for (const photoInfo of albumPhotoInfo) {
// 		const engine = await getEngineForPhoto(photoInfo, resolvedOptions)

// 		switch (engine) {
// 			case 'file-system': {
// 				fileSystemExports.push(photoInfo)
// 				break
// 			}
// 			case 'photos-gui': {
// 				photosGuiExports.push(photoInfo)
// 				break
// 			}
// 			case 'swift-photokit': {
// 				swiftPhotokitExports.push(photoInfo)
// 				break
// 			}
// 		}
// 	}

// 	if (enginelessExports.length > 0) {
// 		for (const photoInfo of enginelessExports) {
// 			log.info(
// 				`No export engine found for photo "${photoInfo.title}" in album "${albumInfo.title}"`,
// 			)
// 		}

// 		throw new Error(
// 			`Unallocated photos in album "${albumInfo.title}", make sure all file types are accounted for in the engine map options`,
// 		)
// 	}

// 	log.info(`Engine allocation:`)
// 	log.info(`fileSystemExports: ${fileSystemExports.length}`)
// 	log.info(`swiftPhotokitExports: ${swiftPhotokitExports.length}`)
// 	log.info(`photosGuiExports: ${photosGuiExports.length}`)

// 	if (photosGuiExports.length > 0) {
// 		// Exporting photos one-by one is often slower than just exporting everything in the album and then deleting, so we do that if there are more than a handful of images...
// 		if (photosGuiExports.length <= 3 && photosGuiExports.length !== albumPhotoCount) {
// 			const exportedPaths: string[] = []
// 			for (const photoInfo of photosGuiExports) {
// 				const exportedPath = await exportViaAppleScriptGui(
// 					photoInfo.uuid,
// 					exportDirectory,
// 					resolvedOptions.appleScriptGuiOptions,
// 				)
// 				exportedPaths.push(...exportedPath)
// 			}

// 			for (const exportPath of exportedPaths) {
// 				exportedPhotos.push({
// 					exportEngine: 'photos-gui',
// 					exportOptions: resolvedOptions,
// 					path: exportPath,
// 					photoInfo: findPhotoInfoByTitleFileName(exportPath, albumPhotoInfo)!,
// 					processOptions: resolvedProcessOptions,
// 				})
// 			}
// 		} else {
// 			// Export everything, and then prune...

// 			const tempDirectory = await fse.mkdtemp(
// 				path.join(
// 					os.tmpdir(),
// 					`com.kitschpatrol.aphex-${githubSlug(identifier)}.photos-gui-album-export.`,
// 				),
// 			)

// 			const exportedPaths = await exportViaAppleScriptGui(
// 				albumInfo.uuid,
// 				tempDirectory,
// 				resolvedOptions.appleScriptGuiOptions,
// 			)

// 			for (const exportPath of exportedPaths) {
// 				// Delete photos that weren't schedule for export with the photos-gui engine
// 				const photoInfo = findPhotoInfoByTitleFileName(exportPath, albumPhotoInfo)

// 				if (photoInfo === undefined || !photosGuiExports.includes(photoInfo)) {
// 					await fse.rm(exportPath, { force: true })
// 				} else {
// 					const destinationPath = path.join(exportDirectory, path.basename(exportPath))

// 					exportedPhotos.push({
// 						exportEngine: 'photos-gui',
// 						exportOptions: resolvedOptions,
// 						path: destinationPath,
// 						photoInfo,
// 						processOptions: resolvedProcessOptions,
// 					})

// 					await fse.move(exportPath, destinationPath)
// 				}
// 			}

// 			// Clean up temp directory
// 			await fse.rm(tempDirectory, { force: true, recursive: true })
// 		}
// 	}

// 	if (fileSystemExports.length > 0) {
// 		for (const photoInfo of fileSystemExports) {
// 			const exportedPath = await exportViaFileSystem(photoInfo, exportDirectory)
// 			exportedPhotos.push({
// 				exportEngine: 'file-system',
// 				exportOptions: resolvedOptions,
// 				path: exportedPath,
// 				photoInfo,
// 				processOptions: resolvedProcessOptions,
// 			})
// 		}
// 	}

// 	if (swiftPhotokitExports.length > 0) {
// 		for (const photoInfo of swiftPhotokitExports) {
// 			const exportedPath = await exportViaSwiftPhotoKit(photoInfo.uuid, exportDirectory)
// 			exportedPhotos.push({
// 				exportEngine: 'swift-photokit',
// 				exportOptions: resolvedOptions,
// 				path: exportedPath,
// 				photoInfo,
// 				processOptions: resolvedProcessOptions,
// 			})
// 		}
// 	}

// 	// Repair metadata in photos-gui exports, which loses the original filename
// 	// TODO do other engines need metadata repair as well?
// 	for (const exportedPhoto of exportedPhotos) {
// 		if (exportedPhoto.exportEngine === 'photos-gui') {
// 			// Copy relevant metadata from the original photo
// 			const clonedKeys = await cloneTags(
// 				exportedPhoto.photoInfo.original.filePath,
// 				exportedPhoto.path,
// 				['credit', 'creator', 'preservedFileName'],
// 			)

// 			log.info(`Cloned metadata keys for "${exportedPhoto.path}": ${clonedKeys.join(', ')}`)
// 		}

// 		// Normalize filename, doesn't touch the directory paths
// 		const cleanPath = normalizeExtension(exportedPhoto.path)
// 		await fse.rename(exportedPhoto.path, cleanPath)
// 		exportedPhoto.path = cleanPath
// 	}

// 	if (resolvedProcessOptions !== undefined) {
// 		const results = await processPhotos(exportedPhotos, exportDirectory, resolvedProcessOptions)

// 		// Update paths to reflect the new location
// 		for (const exportedPhoto of exportedPhotos) {
// 			exportedPhoto.path = results.find(
// 				({ input }) => input.path === exportedPhoto.path,
// 			)!.output.path
// 		}
// 	}

// 	log.info(`Exported ${exportedPhotos.length} photos from "${albumInfo.title}"`)
// 	return exportedPhotos
// }

// // Titles MUST be present and MUST be unique
// function findPhotoInfoByTitleFileName(
// 	titleFileName: string,
// 	photoInfoArray: PhotoInfo[],
// ): PhotoInfo | undefined {
// 	const titleFromFileName = path.basename(titleFileName, path.extname(titleFileName))
// 	const photoInfo = photoInfoArray.find(({ original, title }) => {
// 		assertNonEmptyStringAndNotWhitespace(title)
// 		return (
// 			titleFromFileName === title ||
// 			titleFromFileName === path.basename(original.fileName, path.extname(original.fileName))
// 		)
// 	})

// 	return photoInfo
// }
