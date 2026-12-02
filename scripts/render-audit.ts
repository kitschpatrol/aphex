#!/usr/bin/env -S pnpm tsx

//  Check that the `swift-render` engine produces the same files as File →
//  Export in Photos.app.
//
//  Exports every photo in an album both ways across a matrix of formats, color
//  profiles, and sizes, then compares each pair of files pixel by pixel and tag
//  by tag. Prints a Markdown summary and writes the full results to
//  `render-audit-results/report.json`.
//
//  Useful after a macOS update, since the engine depends on private Photos APIs.
//  The Photos.app side is driven through its GUI, so leave the machine alone
//  while this runs.
//
//  Usage: ./scripts/render-audit.ts <album> [configuration-name ...]

import type { PartialDeep } from 'type-fest'
import { execa } from 'execa'
import fse from 'fs-extra'
import { markdownTable } from 'markdown-table'
import path from 'node:path'
import type { AphexRenderOptions, PhotoInfo } from '../src/aphex-swift/cli-bridge'
import type { ExportViaAppleScriptGuiOptions } from '../src/pipeline/engines/applescript-gui'
import { aphexAlbumInfo, aphexExport, aphexPhotoInfo } from '../src/aphex-swift/cli-bridge'
import { exportViaAppleScriptGui } from '../src/pipeline/engines/applescript-gui'
import { endExiftool, getExiftool } from '../src/utilities/exiftool'
import { getTempDirectory, stripExtension } from '../src/utilities/file'

type Config = {
	gui: PartialDeep<ExportViaAppleScriptGuiOptions>
	name: string
	render: AphexRenderOptions
}

// Each pair of settings is meant to be equivalent
const configurations: Config[] = [
	{
		gui: { colorProfile: 'Original', photoKind: 'PNG' },
		name: 'png-original',
		render: { colorProfile: 'original', format: 'png' },
	},
	{
		gui: { colorProfile: 'sRGB', photoKind: 'PNG' },
		name: 'png-srgb',
		render: { colorProfile: 'srgb', format: 'png' },
	},
	{
		gui: { colorProfile: 'Original', jpegQuality: 'Maximum', photoKind: 'JPEG' },
		name: 'jpeg-maximum-original',
		render: { colorProfile: 'original', format: 'jpeg', quality: 1 },
	},
	{
		gui: { colorProfile: 'Most Compatible', jpegQuality: 'High', photoKind: 'JPEG' },
		name: 'jpeg-high-most-compatible',
		render: { colorProfile: 'most-compatible', format: 'jpeg', quality: 0.75 },
	},
	{
		gui: { colorProfile: 'Display P3', photoKind: 'TIFF', tiffBitDepth: 16 },
		name: 'tiff-16-display-p3',
		render: { bitDepth: 16, colorProfile: 'display-p3', format: 'tiff' },
	},
	{
		gui: { colorProfile: 'AdobeRGB', photoKind: 'TIFF', tiffBitDepth: 8 },
		name: 'tiff-8-adobe-rgb',
		render: { bitDepth: 8, colorProfile: 'adobe-rgb', format: 'tiff' },
	},
	{
		gui: { colorProfile: 'Original', photoKind: 'HEIC' },
		name: 'heic-original',
		render: { colorProfile: 'original', format: 'heic' },
	},
	{
		gui: {
			colorProfile: 'sRGB',
			maxSizeType: 'Dimension',
			maxSizeValue: 1024,
			photoKind: 'PNG',
			photoSize: 'Custom',
		},
		name: 'png-srgb-fit-1024',
		render: { colorProfile: 'srgb', format: 'png', maxHeight: 1024, maxWidth: 1024 },
	},
	{
		gui: {
			colorProfile: 'sRGB',
			jpegQuality: 'Maximum',
			maxSizeType: 'Width',
			maxSizeValue: 2000,
			photoKind: 'JPEG',
			photoSize: 'Custom',
		},
		name: 'jpeg-maximum-srgb-width-2000',
		render: { colorProfile: 'srgb', format: 'jpeg', maxWidth: 2000, quality: 1 },
	},
	{
		gui: {
			colorProfile: 'Original',
			includeLocation: true,
			includeMetadata: true,
			jpegQuality: 'Maximum',
			photoKind: 'JPEG',
		},
		name: 'jpeg-maximum-original-with-metadata',
		render: {
			colorProfile: 'original',
			format: 'jpeg',
			includeLocation: true,
			includeMetadata: true,
			quality: 1,
		},
	},
]

type Comparison = {
	/** The two files are the same byte for byte */
	bytesIdentical: boolean
	configuration: string
	/** Number of pixels that differ at all, `undefined` if the sizes differ */
	differingPixels: number | undefined
	dimensionsGui: string
	dimensionsRender: string
	edited: boolean
	fileName: string
	/** Metadata tags whose values differ, or that only one of the files has */
	metadataDifferences: string[]
	/** Largest difference in any channel of any pixel, as a fraction of full scale */
	peakError: number | undefined
	profileGui: string
	profileRender: string
	renderSeconds: number
	sizeBytesGui: number
	sizeBytesRender: number
	uuid: string
}

const METRIC_REGEX = /^([\d.e+\-]+)(?: \(([\d.e+\-]+)\))?/v

/**
 * Runs an ImageMagick comparison, which reports its metric on stderr and exits
 * with 1 when the images differ
 */
async function magickCompare(metric: 'AE' | 'PAE', a: string, b: string): Promise<number> {
	const { stderr } = await execa('magick', ['compare', '-metric', metric, a, b, 'null:'], {
		reject: false,
	})
	// The metric comes first, as "absolute (normalized)" for PAE and "count
	// (normalized)" for AE, and may be followed by decoder warnings
	const [, absolute, normalized = absolute] = METRIC_REGEX.exec(stderr.trim()) ?? []
	const value = Number(metric === 'PAE' ? normalized : absolute)
	if (absolute === undefined || Number.isNaN(value)) {
		throw new TypeError(`Could not compare "${a}" and "${b}": ${stderr}`)
	}

	return value
}

const IGNORED_TAG_GROUPS = new Set(['Composite', 'ExifTool', 'File', 'System'])
// The embedded profile is compared by name instead, see `getProfile`
const IGNORED_TAG_PREFIXES = ['ICC_Profile', 'ICC-']

async function getMetadata(filePath: string): Promise<Record<string, string>> {
	const raw = await getExiftool().readRaw(filePath, { readArgs: ['-a', '-G1', '-struct'] })
	const tags: Record<string, string> = {}
	for (const [key, value] of Object.entries(raw)) {
		const group = key.split(':', 1)[0] ?? ''
		if (
			!key.includes(':') ||
			IGNORED_TAG_GROUPS.has(group) ||
			IGNORED_TAG_PREFIXES.some((prefix) => group.startsWith(prefix))
		) {
			continue
		}

		tags[key] = JSON.stringify(value)
	}

	return tags
}

/**
 * ImageMagick reads every format the exports come in, including 16 bit TIFF
 */
async function getDimensions(filePath: string): Promise<string> {
	const { stdout } = await execa('magick', ['identify', '-format', '%wx%h', `${filePath}[0]`])
	return stdout.trim()
}

async function getProfile(filePath: string): Promise<string> {
	const { ProfileDescription: profile } = await getExiftool().read(filePath)
	return typeof profile === 'string' ? profile : 'none'
}

async function comparePair(
	guiPath: string,
	renderPath: string,
): Promise<
	Pick<
		Comparison,
		| 'bytesIdentical'
		| 'differingPixels'
		| 'dimensionsGui'
		| 'dimensionsRender'
		| 'metadataDifferences'
		| 'peakError'
		| 'profileGui'
		| 'profileRender'
		| 'sizeBytesGui'
		| 'sizeBytesRender'
	>
> {
	const [guiBytes, renderBytes] = await Promise.all([
		fse.readFile(guiPath),
		fse.readFile(renderPath),
	])
	const dimensionsGui = await getDimensions(guiPath)
	const dimensionsRender = await getDimensions(renderPath)
	const sameDimensions = dimensionsGui === dimensionsRender

	const guiMetadata = await getMetadata(guiPath)
	const renderMetadata = await getMetadata(renderPath)
	const metadataDifferences = [
		...new Set([...Object.keys(guiMetadata), ...Object.keys(renderMetadata)]),
	]
		.filter((key) => guiMetadata[key] !== renderMetadata[key])
		.toSorted()

	return {
		bytesIdentical: guiBytes.equals(renderBytes),
		differingPixels: sameDimensions ? await magickCompare('AE', guiPath, renderPath) : undefined,
		dimensionsGui,
		dimensionsRender,
		metadataDifferences,
		peakError: sameDimensions ? await magickCompare('PAE', guiPath, renderPath) : undefined,
		profileGui: await getProfile(guiPath),
		profileRender: await getProfile(renderPath),
		sizeBytesGui: guiBytes.length,
		sizeBytesRender: renderBytes.length,
	}
}

async function auditConfig(
	config: Config,
	albumUuid: string,
	photos: PhotoInfo[],
): Promise<Comparison[]> {
	console.error(`\n# ${config.name}`)

	// One GUI export for the whole album, named after the original files
	console.error('Exporting via Photos.app GUI...')
	const guiPaths = await exportViaAppleScriptGui(albumUuid, {
		fileName: 'Use File Name',
		includeLocation: false,
		includeMetadata: false,
		photoSize: 'Full Size',
		subfolderFormat: 'None',
		...config.gui,
	})
	const guiDirectory = guiPaths[0] === undefined ? undefined : path.dirname(guiPaths[0])

	const comparisons: Comparison[] = []
	for (const photo of photos) {
		const baseName = stripExtension(photo.original.fileName)
		const guiPath = guiPaths.find((guiPath) => stripExtension(path.basename(guiPath)) === baseName)
		if (guiPath === undefined) {
			console.error(`No GUI export found for "${photo.original.fileName}", skipping`)
			continue
		}

		const renderDirectory = await getTempDirectory('render-audit', config.name)
		const start = performance.now()
		const [renderPath] = await aphexExport(photo.uuid, renderDirectory, { render: config.render })
		if (renderPath === undefined) {
			throw new Error(`Render returned no file for "${photo.original.fileName}"`)
		}

		const renderSeconds = (performance.now() - start) / 1000

		const comparison: Comparison = {
			configuration: config.name,
			edited: photo.edited !== undefined,
			fileName: photo.original.fileName,
			renderSeconds,
			uuid: photo.uuid,
			...(await comparePair(guiPath, renderPath)),
		}
		comparisons.push(comparison)
		console.error(
			`${comparison.differingPixels === 0 ? 'match   ' : 'MISMATCH'} ${photo.original.fileName}`,
		)

		await fse.rm(renderDirectory, { force: true, recursive: true })
	}

	if (guiDirectory !== undefined) {
		await fse.rm(guiDirectory, { force: true, recursive: true })
	}

	return comparisons
}

function renderTable(comparisons: Comparison[]): string {
	const rows = comparisons.map((comparison) => [
		comparison.fileName,
		comparison.edited ? 'yes' : 'no',
		comparison.dimensionsGui === comparison.dimensionsRender
			? comparison.dimensionsRender
			: `${comparison.dimensionsGui} vs ${comparison.dimensionsRender}`,
		comparison.profileGui === comparison.profileRender
			? comparison.profileRender
			: `${comparison.profileGui} vs ${comparison.profileRender}`,
		comparison.differingPixels === undefined ? 'n/a' : String(comparison.differingPixels),
		comparison.peakError === undefined ? 'n/a' : comparison.peakError.toPrecision(3),
		comparison.bytesIdentical ? 'yes' : 'no',
		String(comparison.metadataDifferences.length),
		comparison.renderSeconds.toFixed(1),
	])

	return markdownTable(
		[
			[
				'Photo',
				'Edited',
				'Dimensions',
				'Profile',
				'Differing pixels',
				'Peak error',
				'Same bytes',
				'Differing tags',
				'Render (s)',
			],
			...rows,
		],
		{ align: ['l', 'l', 'l', 'l', 'r', 'r', 'l', 'r', 'r'] },
	)
}

async function main() {
	const [albumIdentifier, ...configNames] = process.argv.slice(2)
	if (albumIdentifier === undefined) {
		console.error('Usage: render-audit.ts <album> [configuration-name ...]')
		console.error(`Configurations: ${configurations.map((config) => config.name).join(', ')}`)
		process.exitCode = 1
		return
	}

	const selected =
		configNames.length === 0
			? configurations
			: configurations.filter((config) => configNames.includes(config.name))

	const [album] = await aphexAlbumInfo(albumIdentifier)
	if (album === undefined) {
		throw new Error(`Album "${albumIdentifier}" not found`)
	}

	const photos = await aphexPhotoInfo(album.uuid)
	console.error(`Auditing ${photos.length} photos in "${album.title}"`)

	const outputDirectory = path.join(process.cwd(), 'render-audit-results')
	await fse.ensureDir(outputDirectory)

	const report: Comparison[] = []
	for (const config of selected) {
		const comparisons = await auditConfig(config, album.uuid, photos)
		report.push(...comparisons)
		await fse.writeJSON(path.join(outputDirectory, 'report.json'), report, { spaces: 2 })
		console.log(`\n## ${config.name}\n\n${renderTable(comparisons)}`)
	}

	const matching = report.filter((comparison) => comparison.differingPixels === 0).length
	console.log(`\n${matching} of ${report.length} exports have identical pixels`)

	await endExiftool()
}

await main()
