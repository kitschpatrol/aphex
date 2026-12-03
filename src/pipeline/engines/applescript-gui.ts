import type { PartialDeep } from 'type-fest'
import { execa } from 'execa'
import path from 'node:path'
import type { ExportViaSwiftRenderOptions } from './swift-render'
import { mergeDefaults } from '../../utilities/defaults'
import { getTempDirectory } from '../../utilities/file'
import { getPackageAssetsPath } from '../../utilities/paths'

/**
 * Mirrors the export sheet in Photos.app. Note that some options are contingent
 * on others.
 *
 * The AppleScript implementation is smart about only "clicking" the necessary
 * options in the GUI.
 */
export type ExportViaAppleScriptGuiOptions = {
	/** "Color Profile" Drop Down */
	colorProfile: 'AdobeRGB' | 'Display P3' | 'Most Compatible' | 'Original' | 'sRGB'
	/** "File Name" Drop Down */
	fileName: 'Album Name With Number' | 'Sequential' | 'Use File Name' | 'Use Title'
	/** "Include Location Information" Checkbox */
	includeLocation: boolean
	/** "Include Title, Keywords, and Caption" Checkbox */
	includeMetadata: boolean
	/**
	 * "JPEG Quality" Drop Down
	 *
	 * Only applies if `photoKind` is `JPEG`
	 */
	jpegQuality: 'High' | 'Low (smallest Size)' | 'Maximum' | 'Medium'
	/**
	 * "Size Max" Drop Down
	 *
	 * Only applies if `photoSize` is `Custom`
	 */
	maxSizeType: 'Dimension' | 'Height' | 'Width'
	/**
	 * "Size Max of" text field
	 *
	 * Only applies if `photoSize` is `Custom`
	 */
	maxSizeValue: number
	/** "Photo Kind" Drop Down */
	photoKind: 'HEIC' | 'JPEG' | 'PNG' | 'TIFF'
	/** "Size" Drop Down */
	photoSize: 'Custom' | 'Full Size' | 'Large' | 'Medium' | 'Small'
	/**
	 * "Sequential Prefix" Text Field
	 *
	 * Only applies if `fileName` is `Sequential`
	 */
	sequentialPrefix: string
	/** "Subfolder Format" Drop Down */
	subfolderFormat: 'Moment Name' | 'None'
	/**
	 * "16 Bit" Checkbox
	 *
	 * Only applies if `photoKind` is `TIFF`
	 */
	tiffBitDepth: 8 | 16
}

/** Apple's defaults, but these are overridden by Aphex by default */
const defaultExportViaAppleScriptGuiOptions: ExportViaAppleScriptGuiOptions = {
	colorProfile: 'Most Compatible',
	fileName: 'Use File Name',
	includeLocation: true,
	includeMetadata: true,
	jpegQuality: 'High',
	maxSizeType: 'Dimension',
	maxSizeValue: 2048,
	photoKind: 'JPEG',
	photoSize: 'Large',
	sequentialPrefix: '',
	subfolderFormat: 'None',
	tiffBitDepth: 8,
}

const GUI_COLOR_PROFILES = {
	'adobe-rgb': 'AdobeRGB',
	'display-p3': 'Display P3',
	'most-compatible': 'Most Compatible',
	original: 'Original',
	srgb: 'sRGB',
} as const

const GUI_PHOTO_KINDS = { heic: 'HEIC', jpeg: 'JPEG', png: 'PNG', tiff: 'TIFF' } as const

// The compression quality behind each choice in the "JPEG Quality" drop down
const GUI_JPEG_QUALITIES = [
	{ name: 'Low (smallest Size)', quality: 0.25 },
	{ name: 'Medium', quality: 0.5 },
	{ name: 'High', quality: 0.75 },
	{ name: 'Maximum', quality: 1 },
] as const

/**
 * Work out the export sheet settings that come closest to a set of
 * `swift-render` options, for exporting through the GUI what couldn't be
 * rendered. The sheet drives the same renderer, so matching settings give the
 * same image.
 *
 * Transparency is not covered: the sheet always flattens it onto white,
 * whatever `preserveAlpha` and `background` say.
 *
 * @returns The settings, and whether they match the options exactly. They can't
 *   for a JPEG quality between the sheet's four levels, or for a width and a
 *   height limit that differ.
 */
export function getAppleScriptGuiOptionsForRender(renderOptions: ExportViaSwiftRenderOptions): {
	exact: boolean
	options: Partial<ExportViaAppleScriptGuiOptions>
} {
	const { bitDepth, colorProfile, format, includeLocation, includeMetadata, quality } =
		renderOptions
	// The renderer works in whole pixels too
	const maxWidth =
		renderOptions.maxWidth === undefined ? undefined : Math.floor(renderOptions.maxWidth)
	const maxHeight =
		renderOptions.maxHeight === undefined ? undefined : Math.floor(renderOptions.maxHeight)

	let exact = true
	const options: Partial<ExportViaAppleScriptGuiOptions> = {
		colorProfile: GUI_COLOR_PROFILES[colorProfile],
		includeLocation,
		includeMetadata,
		photoKind: GUI_PHOTO_KINDS[format],
		photoSize: 'Full Size',
		tiffBitDepth: bitDepth,
	}

	if (format === 'jpeg') {
		let closest: (typeof GUI_JPEG_QUALITIES)[number] = GUI_JPEG_QUALITIES[0]
		for (const level of GUI_JPEG_QUALITIES) {
			if (Math.abs(level.quality - quality) < Math.abs(closest.quality - quality)) {
				closest = level
			}
		}

		options.jpegQuality = closest.name
		exact &&= closest.quality === quality
	}

	if (maxWidth !== undefined || maxHeight !== undefined) {
		options.photoSize = 'Custom'
		if (maxWidth === undefined || maxHeight === undefined) {
			options.maxSizeType = maxWidth === undefined ? 'Height' : 'Width'
			options.maxSizeValue = maxWidth ?? maxHeight
		} else {
			// The sheet takes one limit. Applying the smaller one to both sides
			// keeps within both, but can come out smaller than the render would.
			options.maxSizeType = 'Dimension'
			options.maxSizeValue = Math.min(maxWidth, maxHeight)
			exact &&= maxWidth === maxHeight
		}
	}

	return { exact, options }
}

/**
 * Export a photo, or every photo in an album, through the Photos.app export
 * sheet, by automating its GUI with AppleScript.
 *
 * @returns The paths of the exported files, in a new temporary directory. Move
 *   them and remove the directory afterwards.
 */
export async function exportViaAppleScriptGui(
	/**
	 * UUID of either a photo or an album
	 */
	uuid: string,
	options?: PartialDeep<ExportViaAppleScriptGuiOptions>,
): Promise<string[]> {
	const tempDirectory = await getTempDirectory('engine', 'applescript-gui')

	const {
		colorProfile,
		fileName,
		includeLocation,
		includeMetadata,
		jpegQuality,
		maxSizeType,
		maxSizeValue,
		photoKind,
		photoSize,
		sequentialPrefix,
		subfolderFormat,
		tiffBitDepth,
	} = mergeDefaults(options, defaultExportViaAppleScriptGuiOptions)

	// Passed in order of appearance in the UI
	// Due to the nature of the implementation, there's no streaming output, just
	// a report at the end
	const appleScriptPath = path.join(
		getPackageAssetsPath(import.meta),
		'applescript-gui.applescript',
	)
	let stderr: string
	try {
		const result = await execa('osascript', [
			appleScriptPath,
			uuid,
			tempDirectory,
			photoKind,
			jpegQuality,
			tiffBitDepth.toString(),
			colorProfile,
			photoSize,
			maxSizeType,
			maxSizeValue.toString(),
			includeMetadata.toString(),
			includeLocation.toString(),
			fileName,
			sequentialPrefix,
			subfolderFormat,
		])
		stderr = result.stderr
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error)
		throw new Error(`Failed to export "${uuid}" via the Photos GUI: ${errorMessage}`, {
			cause: error,
		})
	}

	// Osascript logs to stderr, which can also carry unrelated system noise, so
	// only lines naming files in the export directory count as results
	const results = stderr.split('\n').filter((line) => line.startsWith(`${tempDirectory}/`))
	if (results.length === 0) {
		throw new Error(`No files exported for "${uuid}" via the Photos GUI. Output: ${stderr}`)
	}

	return results
}
