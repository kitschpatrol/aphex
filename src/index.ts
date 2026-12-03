/* eslint-disable complexity */

import type { OmitDeep, PartialDeep, Simplify } from 'type-fest'
import fse from 'fs-extra'
import path from 'node:path'
import type { AlbumInfo, PhotoInfo } from './aphex-swift/cli-bridge'
import type { ExportApplePhotoOptions, ExportApplePhotoResult } from './pipeline/image-export'
import type { ManageMetadataOptions, ManageMetadataResult } from './pipeline/image-metadata'
import type { ProcessImageOptions, ProcessImageResult } from './pipeline/image-process'
import type { SyncOptions, SyncResult } from './pipeline/image-sync'
import { resolveIdentifiers, resolvePhotoIdentifier } from './aphex-swift/identifiers'
import {
	defaultExportApplePhotoOptions,
	exportApplePhotos,
	getImagePathWithFileName,
} from './pipeline/image-export'
import { defaultManageMetadataOptions, manageMetadataBatch } from './pipeline/image-metadata'
import { defaultProcessImageOptions, processPhotos } from './pipeline/image-process'
import { getSyncPlanForImages } from './pipeline/image-sync'
import { mergeDefaults } from './utilities/defaults'
import { ensureDirectoryExists, getTempDirectory, stripExtension } from './utilities/file'
import { assertSingleElement } from './utilities/general'
import { log } from './utilities/log'
export {
	aphexAlbumInfo as getAlbumInfo,
	aphexPhotoInfo as getPhotoInfo,
	interactiveSessionStart,
	interactiveSessionStop,
} from './aphex-swift/cli-bridge'

/**
 * Re-exported so the Piscina worker (`dist/workers/process-image-worker.js`)
 * can `import` it from the package entry at runtime. Not part of the public
 * API; signature and behavior may change without notice.
 *
 * @internal
 */
export { processImage } from './pipeline/image-process'

// Cleanup function for exiftool processes
export { endExiftool } from './utilities/exiftool'

export { IMAGE_MIME_TYPES } from './utilities/image/mime'
export type { ImageMimeType } from './utilities/image/mime'

export { setLogger } from './utilities/log'

/**
 * Fill in everything a partial `ExportOptions` object leaves out with the
 * library defaults. Exported for unplugin-aphex.
 */
export function mergeDefaultExportOptions(
	options: PartialDeep<ExportOptions> | undefined,
): ExportOptions {
	return mergeDefaults(options, defaultExportOptions)
}

/**
 * Everything that controls an export, one group of options per stage. Every
 * stage but the export itself can be skipped by passing `'disabled'`.
 */
export type ExportOptions = {
	/**
	 * How photos are read out of the Photos.app library, and how the exported
	 * files are named.
	 */
	exportOptions: ExportApplePhotoOptions
	/**
	 * Which metadata is carried over to the exported files, and whether it is
	 * validated.
	 */
	metadataOptions: 'disabled' | ManageMetadataOptions
	/**
	 * Resizing, compression, and color profile normalization of the exported
	 * files.
	 */
	processOptions: 'disabled' | ProcessImageOptions
	/**
	 * Skipping photos whose exported file is already up to date, and deleting
	 * files that are out of date.
	 */
	syncOptions: 'disabled' | SyncOptions
}

// Needs to be here to avoid circular import
export const defaultSyncOptions: SyncOptions = {
	deleteOthers: false,
	deleteTarget: true,
	diffStrategies: [
		'file-name',
		'photo-info',
		'export-options',
		'process-options',
		'metadata-options',
		'exif-tags',
	],
	forceUpdate: false,
}

export const defaultExportOptions: ExportOptions = {
	exportOptions: defaultExportApplePhotoOptions,
	metadataOptions: defaultManageMetadataOptions,
	processOptions: defaultProcessImageOptions,
	syncOptions: defaultSyncOptions,
}

/**
 * What each stage did for one photo. A stage that was disabled, or skipped
 * because the photo was already up to date, is `undefined`. Fields that
 * `ExportResult` already carries are left out.
 */
type ExportResults = {
	exportResult:
		Simplify<Omit<ExportApplePhotoResult, 'exportOptions' | 'path' | 'photoInfo'>> | undefined
	metadataResult: Simplify<Omit<ManageMetadataResult, 'photoInfo'>> | undefined
	processResult:
		Simplify<OmitDeep<ProcessImageResult, 'input.path' | 'output.path' | 'path'>> | undefined
	syncResult: Simplify<Omit<SyncResult['plan'][number], 'photoInfo'>> | undefined
}

/**
 * The outcome of exporting one photo.
 */
export type ExportResult = {
	/**
	 * The options the export ran with, defaults included.
	 */
	options: ExportOptions
	/**
	 * Where the exported file is. For a photo that was already up to date, this
	 * is the existing file.
	 */
	path: string
	photoInfo: PhotoInfo
	results: ExportResults
}

/**
 * Export a single photo from the Photos.app library to a directory.
 *
 * @param identifier A photo's UUID, a path like `Album/Title` or
 *   `Folder/Album/IMG_1234.jpeg`, or a `PhotoInfo` from `getPhotoInfo`.
 * @param destinationDirectory Created if it doesn't exist. A leading `~` is
 *   expanded.
 * @param options Anything left out falls back to the library defaults.
 * @throws {Error} If the identifier matches no photo, or more than one.
 */
export async function exportPhoto(
	identifier: PhotoInfo | string,
	destinationDirectory: string,
	options?: PartialDeep<ExportOptions>,
): Promise<ExportResult> {
	const photoInfo = await resolvePhotoIdentifier(identifier)
	const result = await exportPhotos([photoInfo], destinationDirectory, options)
	assertSingleElement(result)
	return result[0]
}

/**
 * Export any number of photos and albums from the Photos.app library to a
 * directory.
 *
 * Each photo goes through the stages that are enabled in `options`: checking
 * whether an up-to-date export already exists, exporting from Photos.app,
 * processing, and writing metadata.
 *
 * @param identifiers Any mix of photo and album identifiers: UUIDs, paths like
 *   `Album/Title` or `Folder/Album`, and `PhotoInfo` or `AlbumInfo` objects. An
 *   album stands for every photo in it.
 * @param destinationDirectory Created if it doesn't exist. A leading `~` is
 *   expanded.
 * @param options Anything left out falls back to the library defaults.
 *
 * @returns One result per photo, in a flat list. A photo that is identified
 *   more than once is exported once.
 * @throws {Error} If the identifiers match no photos.
 */
export async function exportPhotos(
	identifiers: Array<AlbumInfo | PhotoInfo | string>,
	destinationDirectory: string,
	options?: PartialDeep<ExportOptions>,
): Promise<ExportResult[]> {
	const resolvedOptions = mergeDefaultExportOptions(options)
	const { exportOptions, metadataOptions, processOptions, syncOptions } = resolvedOptions
	const resolvedDestinationDirectory = await ensureDirectoryExists(destinationDirectory)
	const photoInfos = await resolveIdentifiers(identifiers)

	// ------------------------------------------------------------

	// Syncing
	let syncResult: SyncResult | undefined
	if (syncOptions !== 'disabled') {
		syncResult = await getSyncPlanForImages(photoInfos, resolvedDestinationDirectory, {
			exportOptions: resolvedOptions,
			options: syncOptions,
		})

		// Sanity check
		if (syncResult.plan.length !== photoInfos.length) {
			throw new Error('Sync plan length does not match photos length')
		}
	}

	// Prep export results and reconcile sync results if applicable
	const exportResults: ExportResult[] = photoInfos.map((photoInfo, index) => {
		const syncPlan = syncResult?.plan[index]
		const exportResult: ExportResult = {
			options: resolvedOptions,
			path: syncPlan?.status === 'unchanged' ? (syncPlan.matchFilePath ?? '') : '', // May be set later
			photoInfo,
			results: {
				exportResult: undefined, // May be set later
				metadataResult: undefined, // May be set later
				processResult: undefined, // May be set later
				syncResult: syncPlan ? cleanSyncResult(syncPlan) : undefined,
			},
		}

		return exportResult
	})

	// Early exit if everything is unchanged
	if (
		exportResults.every((exportResult) => exportResult.results.syncResult?.status === 'unchanged')
	) {
		await deleteStaleFiles(syncResult?.toDelete, exportResults)
		return exportResults
	}

	// Detect name collisions and enable UUID fragment to disambiguate
	const seenBaseNames = new Set<string>()
	let hasCollision = false
	for (const exportResult of exportResults) {
		if (exportResult.results.syncResult?.status === 'unchanged') {
			continue
		}

		const baseName = path.basename(
			getImagePathWithFileName(
				exportResult.photoInfo,
				'placeholder.jpg',
				exportOptions.fileNameSluggify,
				exportOptions.fileNameAppendUuidFragment,
				exportOptions.fileNameNormalizeExtensions,
				exportOptions.fileNamePrecedence,
			),
			path.extname('placeholder.jpg'),
		)
		if (seenBaseNames.has(baseName)) {
			hasCollision = true
			break
		}

		seenBaseNames.add(baseName)
	}

	if (hasCollision && !exportOptions.fileNameAppendUuidFragment) {
		log.warn(
			'Name collision detected among exported photos, enabling UUID fragment to disambiguate',
		)
		exportOptions.fileNameAppendUuidFragment = true
	}

	// ------------------------------------------------------------

	// Exporting from Photos.app
	const exportDirectory =
		processOptions === 'disabled'
			? resolvedDestinationDirectory
			: await getTempDirectory('export-photo')

	const applePhotosExportResults = await exportApplePhotos(
		// Get subset of photos we're actually working with based on sync results
		exportResults
			.filter((exportResult) => exportResult.results.syncResult?.status !== 'unchanged')
			.map((exportResult) => exportResult.photoInfo),
		exportDirectory,
		exportOptions,
	)

	// Update export results with the exported paths
	for (const exportResult of exportResults) {
		if (exportResult.results.syncResult?.status === 'unchanged') {
			continue
		}

		const matchingExportResult = applePhotosExportResults.find(
			(photoExportResult) => photoExportResult.photoInfo.uuid === exportResult.photoInfo.uuid,
		)

		if (matchingExportResult) {
			exportResult.path = matchingExportResult.path
			exportResult.results.exportResult = cleanExportResults(matchingExportResult)
		} else {
			log.warn(
				`No export result found for photo "${exportResult.photoInfo.title ?? exportResult.photoInfo.uuid}"`,
			)
		}
	}

	// ------------------------------------------------------------

	// Processing
	if (processOptions !== 'disabled') {
		const processResults = await processPhotos(
			exportResults
				.filter((exportResult) => exportResult.results.syncResult?.status !== 'unchanged')
				.map((exportResult) => exportResult.path),
			destinationDirectory,
			processOptions,
		)

		// Clean up temp export directory
		await fse.rm(exportDirectory, { force: true, recursive: true })

		// Update export results with the processed paths
		for (const exportResult of exportResults) {
			if (exportResult.results.syncResult?.status === 'unchanged') {
				continue
			}

			const matchingProcessResult = processResults.find(
				(processResult) =>
					stripExtension(path.basename(processResult.path)) ===
					stripExtension(path.basename(exportResult.path)),
			)

			if (matchingProcessResult) {
				exportResult.path = matchingProcessResult.path
				exportResult.results.processResult = cleanProcessResults(matchingProcessResult)
			} else {
				log.warn(
					`No process result found for photo "${exportResult.photoInfo.title ?? exportResult.photoInfo.uuid}"`,
				)
			}
		}
	}

	// ------------------------------------------------------------

	// Metadata
	if (metadataOptions !== 'disabled') {
		const targetPhotos = exportResults.filter(
			(exportResult) => exportResult.results.syncResult?.status !== 'unchanged',
		)

		const metadataResults = await manageMetadataBatch(
			targetPhotos.map((exportResult) => exportResult.photoInfo),
			targetPhotos.map((exportResult) => exportResult.path),
			{
				exportOptions: resolvedOptions,
				exportResults: targetPhotos.map((exportResult) => exportResult.results.exportResult),
				options: metadataOptions,
			},
		)

		// Update export results with the exported paths
		for (const exportResult of exportResults) {
			const matchingMetadataResult = metadataResults.find(
				(photoExportResult) => photoExportResult.photoInfo.uuid === exportResult.photoInfo.uuid,
			)

			if (matchingMetadataResult) {
				exportResult.results.metadataResult = cleanMetadataResults(matchingMetadataResult)
			}
		}
	}

	// ------------------------------------------------------------

	// Sync deletions wait until here, so that a run that fails leaves the
	// existing exports alone
	await deleteStaleFiles(syncResult?.toDelete, exportResults)

	return exportResults
}

/**
 * Delete the files a sync plan marked for deletion, now that the export has
 * gone through.
 *
 * A file that a result points to stays, since a new export can take the place
 * of an old one under the same name. So does an out-of-date export that nothing
 * took the place of.
 */
async function deleteStaleFiles(
	toDelete: string[] | undefined,
	exportResults: ExportResult[],
): Promise<void> {
	if (toDelete === undefined || toDelete.length === 0) {
		return
	}

	// Compared by identity instead of by path, because two spellings of a path
	// can name the same file on a case-insensitive volume
	const keep = new Set<string>()
	for (const { path: resultPath, results } of exportResults) {
		const identity = resultPath === '' ? undefined : await getFileIdentity(resultPath)
		const staleIdentity =
			identity === undefined && results.syncResult?.matchFilePath !== undefined
				? await getFileIdentity(results.syncResult.matchFilePath)
				: undefined

		for (const kept of [identity, staleIdentity]) {
			if (kept !== undefined) {
				keep.add(kept)
			}
		}
	}

	for (const file of toDelete) {
		const identity = await getFileIdentity(file)
		if (identity !== undefined && !keep.has(identity)) {
			await fse.rm(file, { force: true })
		}
	}
}

/**
 * A string that is the same for every path that leads to one file
 *
 * @returns Undefined if there is no file at the path
 */
async function getFileIdentity(filePath: string): Promise<string | undefined> {
	try {
		const { dev, ino } = await fse.stat(filePath, { bigint: true })
		return `${dev}:${ino}`
	} catch {
		return undefined
	}
}

function cleanExportResults(result: ExportApplePhotoResult): ExportResults['exportResult'] {
	return {
		exportDegraded: result.exportDegraded,
		exportEngine: result.exportEngine,
	}
}

function cleanMetadataResults(result: ManageMetadataResult): ExportResults['metadataResult'] {
	const { photoInfo: _, ...rest } = result

	return {
		...rest,
	}
}

function cleanSyncResult(result: SyncResult['plan'][number]): ExportResults['syncResult'] {
	const { photoInfo: _, ...rest } = result
	return { ...rest }
}

function cleanProcessResults(
	result: ProcessImageResult | undefined,
): ExportResults['processResult'] {
	if (result === undefined) {
		return undefined
	}

	const { input, output, path: _path, ...rest } = result
	const { path: _inputPath, ...strippedInput } = input
	const { path: _outputPath, ...strippedOutput } = output

	return {
		...rest,
		input: strippedInput,
		output: strippedOutput,
	}
}
