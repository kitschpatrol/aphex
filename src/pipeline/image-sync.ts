/* eslint-disable complexity */

import type { PartialDeep } from 'type-fest'
import { deepEqual } from 'fast-equals'
import fse from 'fs-extra'
import path from 'node:path'
import type { AlbumInfo, PhotoInfo } from '../aphex-swift/cli-bridge'
import type { ExportOptions } from '../index'
import type { ImageTags } from '../utilities/image/tags'
import { resolveIdentifiers, resolvePhotoIdentifier } from '../aphex-swift/identifiers'
import { defaultExportOptions, defaultSyncOptions } from '../index'
import { mergeDefaults } from '../utilities/defaults'
import { stripExtension } from '../utilities/file'
import { getTags } from '../utilities/image/tags'
import { getImagePathWithFileName } from './image-export'

// Diff strategy compares the matched file in the destination directory
// to the file under export consideration in Photos.app
// TODO more strategies...
// | 'modifiedTime' | 'visual'
export type DiffStrategy =
	| 'exif-tags'
	| 'export-options'
	| 'file-name'
	| 'force-update' // Special case
	| 'metadata-options'
	| 'photo-info'
	| 'process-options'

export type SyncOptions = {
	/**
	 * Delete every file in the destination directory that isn't the export of one
	 * of the photos being exported.
	 */
	deleteOthers: boolean
	/**
	 * Delete a photo's existing export when it is out of date, once it has been
	 * exported again. A new export of the same name replaces the old one either
	 * way.
	 */
	deleteTarget: boolean
	/**
	 * The checks that decide whether a photo's existing export is out of date,
	 * tried in order until one finds a difference:
	 *
	 * - `file-name`: the name the export would get has changed
	 * - `photo-info`: the photo changed in the library, for example by an edit
	 * - `export-options`, `process-options`, `metadata-options`: that group of
	 *   options differs from the ones the export was made with. `export-options`
	 *   also finds a difference if the export fell short of its options, because
	 *   a render failed and the Photos.app GUI couldn't do the same.
	 * - `exif-tags`: the synced tags differ between the original and the export
	 */
	diffStrategies: DiffStrategy[]
	/**
	 * Treat every existing export as out of date.
	 */
	forceUpdate: boolean
}

export type SyncResult = {
	plan: Array<{
		diffedVia: DiffStrategy | undefined
		matchFilePath: string | undefined
		photoInfo: PhotoInfo
		status: 'changed' | 'new' | 'unchanged'
	}>
	toDelete: string[]
}

/**
 * Create a sync plan for a single photo
 */
export async function getSyncPlanForImage(
	identifier: PhotoInfo | string,
	destinationDirectory: string,
	{
		exportOptions,
		options,
	}: {
		exportOptions?: PartialDeep<ExportOptions>
		options?: PartialDeep<SyncOptions>
	} = {},
): Promise<SyncResult> {
	return getSyncPlanForImages([await resolvePhotoIdentifier(identifier)], destinationDirectory, {
		exportOptions,
		options,
	})
}

type DestinationFile = {
	filePath: string
	tags: ImageTags | undefined
}

// TODO theoretically limit to file name matches to do fewer tag lookups, but not really worth it...
async function getDestinationFiles(destinationDirectory: string): Promise<DestinationFile[]> {
	const entries = await fse.readdir(destinationDirectory, { withFileTypes: true })
	const files = entries.filter((entry) => entry.isFile())

	return Promise.all(
		files.map(async (file): Promise<DestinationFile> => {
			const filePath = path.join(destinationDirectory, file.name)

			// Check if file exists before reading tags
			// Handles case where file was deleted between readdir and getTags
			if (!(await fse.pathExists(filePath))) {
				return {
					filePath,
					tags: undefined,
				}
			}

			// Wrap in try-catch to handle unreadable files gracefully
			// (e.g., file deleted after existence check, file locked, corrupted, etc.)
			try {
				return {
					filePath,
					tags: await getTags(filePath),
				}
			} catch {
				return {
					filePath,
					tags: undefined,
				}
			}
		}),
	)
}

/**
 * Create a sync plan
 *
 * TODO how to handle non-image files?
 */
export async function getSyncPlanForImages(
	identifiers: Array<AlbumInfo | PhotoInfo | string>,
	destinationDirectory: string,
	{
		exportOptions,
		options,
	}: {
		/** Need whole export options configuration for effective diffing */
		exportOptions?: PartialDeep<ExportOptions>
		options?: PartialDeep<SyncOptions>
	} = {},
): Promise<SyncResult> {
	const resolvedOptions = mergeDefaults(options, defaultSyncOptions)
	// TODO don't apply defaults to export options?
	const resolvedExportOptions = mergeDefaults(exportOptions, defaultExportOptions)

	const photoInfos = await resolveIdentifiers(identifiers)

	const syncResult: SyncResult = {
		plan: [],
		toDelete: [],
	}

	// Get files in the destination directory and their tag data...
	const destinationFiles = await getDestinationFiles(destinationDirectory)

	for (const sourcePhotoInfo of photoInfos) {
		// Match against UUID, insensitive to file names, formats, etc.
		const matchingDestinationFile = destinationFiles.find(
			(file) => file.tags?.aphexMetadata?.photoInfo.uuid === sourcePhotoInfo.uuid,
		)

		if (matchingDestinationFile === undefined) {
			syncResult.plan.push({
				diffedVia: undefined,
				matchFilePath: undefined,
				photoInfo: sourcePhotoInfo,
				status: 'new',
			})
			continue
		}

		const sourcePhotoFileBaseName = stripExtension(
			getImagePathWithFileName(
				sourcePhotoInfo,
				'', // Skip full path
				resolvedExportOptions.exportOptions.fileNameSluggify,
				resolvedExportOptions.exportOptions.fileNameAppendUuidFragment,
				resolvedExportOptions.exportOptions.fileNameNormalizeExtensions,
				resolvedExportOptions.exportOptions.fileNamePrecedence,
			),
		)

		const differenceFound = await isDifferent(
			resolvedOptions.diffStrategies,
			sourcePhotoInfo,
			sourcePhotoFileBaseName,
			matchingDestinationFile.filePath,
			matchingDestinationFile.tags,
			resolvedExportOptions,
			resolvedOptions.forceUpdate,
		)

		if (differenceFound !== false) {
			if (resolvedOptions.deleteTarget) {
				syncResult.toDelete.push(matchingDestinationFile.filePath)
			}

			syncResult.plan.push({
				diffedVia: differenceFound,
				matchFilePath: matchingDestinationFile.filePath,
				photoInfo: sourcePhotoInfo,
				status: 'changed',
			})
			continue
		}

		syncResult.plan.push({
			diffedVia: undefined,
			matchFilePath: matchingDestinationFile.filePath,
			photoInfo: sourcePhotoInfo,
			status: 'unchanged',
		})
	}

	// Figure out deletion
	if (resolvedOptions.deleteOthers) {
		syncResult.toDelete = [
			...syncResult.toDelete,
			...destinationFiles
				.filter((file) => syncResult.plan.every((plan) => plan.matchFilePath !== file.filePath))
				.map((file) => file.filePath),
		]
	}

	// Ensure toDelete is unique
	syncResult.toDelete = [...new Set(syncResult.toDelete)]

	return syncResult
}

/**
 * The options an export was made with are kept as JSON in the exported file.
 * JSON drops options that are `undefined`, so current options only compare
 * equal to stored ones after the same round trip.
 */
function asStored(options: unknown): unknown {
	// eslint-disable-next-line unicorn/prefer-structured-clone -- A structured clone would keep the undefined values
	return JSON.parse(JSON.stringify(options))
}

/**
 * See if there's a difference between the source image and the target image
 *
 * @returns The first strategy that found a difference, or false if none did
 */
async function isDifferent(
	diffStrategies: DiffStrategy[],
	sourcePhotoInfo: PhotoInfo,
	sourcePhotoFileBaseName: string,
	matchPhotoFilePath: string,
	matchPhotoTags: ImageTags | undefined,
	exportOptions: ExportOptions,
	forceUpdate: boolean,
): Promise<DiffStrategy | false> {
	if (forceUpdate) {
		return 'force-update'
	}

	// Soft memoization...
	let sourceTags: ImageTags | undefined

	async function strategyFindsDifference(diffStrategy: DiffStrategy): Promise<boolean> {
		switch (diffStrategy) {
			case 'exif-tags': {
				sourceTags ??= await getTags(sourcePhotoInfo.original.filePath)

				return (
					matchPhotoTags === undefined ||
					sourceTags.credit !== matchPhotoTags.credit ||
					sourceTags.creator !== matchPhotoTags.creator ||
					sourceTags.description !== matchPhotoTags.description ||
					sourceTags.preservedFileName !== matchPhotoTags.preservedFileName ||
					sourceTags.label !== matchPhotoTags.label
				)
			}

			case 'export-options': {
				return (
					matchPhotoTags === undefined ||
					// Made by a fallback engine that couldn't do what the options ask for
					matchPhotoTags.aphexMetadata?.exportDegraded === true ||
					!deepEqual(
						asStored(exportOptions.exportOptions),
						matchPhotoTags.aphexMetadata?.exportOptions.exportOptions,
					)
				)
			}

			case 'file-name': {
				// Ignore extension because it's too much work to figure out the final file extension
				// But this can still change if the "title" changes in a source photo...
				return stripExtension(path.basename(matchPhotoFilePath)) !== sourcePhotoFileBaseName
			}

			case 'force-update': {
				// Special case... normally handled by flag instead
				return true
			}

			case 'metadata-options': {
				sourceTags ??= await getTags(sourcePhotoInfo.original.filePath)

				return (
					matchPhotoTags === undefined ||
					!deepEqual(
						asStored(exportOptions.metadataOptions),
						matchPhotoTags.aphexMetadata?.exportOptions.metadataOptions,
					)
				)
			}

			case 'photo-info': {
				return (
					matchPhotoTags === undefined ||
					!deepEqual(sourcePhotoInfo, matchPhotoTags.aphexMetadata?.photoInfo)
				)
			}

			case 'process-options': {
				// We skip sync options since they shouldn't affect the exported image!
				return (
					matchPhotoTags === undefined ||
					!deepEqual(
						asStored(exportOptions.processOptions),
						matchPhotoTags.aphexMetadata?.exportOptions.processOptions,
					)
				)
			}
		}
	}

	for (const diffStrategy of diffStrategies) {
		if (await strategyFindsDifference(diffStrategy)) {
			return diffStrategy
		}
	}

	return false
}
