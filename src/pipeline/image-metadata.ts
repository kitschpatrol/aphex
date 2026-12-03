import type { PartialDeep } from 'type-fest'
import type { ExportOptions } from '..'
import type { PhotoInfo } from '../aphex-swift/cli-bridge'
import type { AphexMetadata, ImageTags, ValidateTagsResult } from '../utilities/image/tags'
import type { ExportApplePhotoResult } from './image-export'
import { resolveIdentifiers, resolvePhotoIdentifier } from '../aphex-swift/identifiers'
import { mergeDefaults } from '../utilities/defaults'
import { cloneTags, setTags, validateTags } from '../utilities/image/tags'

export type ManageMetadataOptions = {
	/**
	 * Copy `tagsToSync` from a photo's original file onto the edited image
	 * Photos.app stores for it. Note that this writes to a file inside the
	 * Photos.app library.
	 */
	syncToEdited: boolean
	/**
	 * Copy `tagsToSync` from a photo's original file to the exported file.
	 */
	syncToTarget: boolean
	/**
	 * The XMP tags to copy.
	 */
	tagsToSync: Array<keyof ImageTags>
	/**
	 * Check that the exported file has the expected tags, and log a warning for
	 * any that are missing.
	 */
	validate: boolean
	/**
	 * Record the photo's library information and the export options in the
	 * exported file. Sync relies on this to recognize files that are up to date.
	 */
	writeAphexMetadata: boolean
}

export const defaultManageMetadataOptions: ManageMetadataOptions = {
	syncToEdited: true,
	syncToTarget: true,
	tagsToSync: ['label', 'preservedFileName', 'creator', 'credit', 'description'],
	validate: true,
	writeAphexMetadata: true,
}

/** How a photo was exported, as far as it is recorded in the exported file */
type ExportRecord = Pick<ExportApplePhotoResult, 'exportDegraded' | 'exportEngine'>

export type ManageMetadataResult = {
	photoInfo: PhotoInfo
	tagsToEdited: Array<keyof ImageTags> | undefined
	tagsToTarget: Array<keyof ImageTags> | undefined
	validationResult: undefined | ValidateTagsResult
}

/**
 * Manage metadata for a batch of photos
 */
export async function manageMetadataBatch(
	identifiers: Array<PhotoInfo | string>,
	targetFilePaths: string[],
	{
		exportOptions,
		exportResults,
		options,
	}: {
		exportOptions?: ExportOptions
		/** How each photo was exported, in the order of the identifiers */
		exportResults?: Array<ExportRecord | undefined>
		options?: PartialDeep<ManageMetadataOptions>
	} = {},
): Promise<ManageMetadataResult[]> {
	const photoInfos = await resolveIdentifiers(identifiers)

	if (photoInfos.length !== targetFilePaths.length) {
		throw new Error('Photo infos and target files length mismatch')
	}

	return Promise.all(
		photoInfos.map(async (photoInfo, index) => {
			const targetFilePath = targetFilePaths[index]

			if (targetFilePath === undefined) {
				throw new Error(`Missing target file path for photo "${photoInfo.uuid}"`)
			}

			return manageMetadata(photoInfo, targetFilePath, {
				exportOptions,
				exportResult: exportResults?.[index],
				options,
			})
		}),
	)
}

/**
 * Carry metadata over to one exported photo, as configured in `options`
 */
export async function manageMetadata(
	identifier: PhotoInfo | string,
	targetFilePath: string,
	{
		exportOptions,
		exportResult,
		options,
	}: {
		/** Recorded in the exported file when `writeAphexMetadata` is on */
		exportOptions?: ExportOptions
		/** Recorded along with `exportOptions` */
		exportResult?: ExportRecord
		options?: PartialDeep<ManageMetadataOptions>
	} = {},
): Promise<ManageMetadataResult> {
	const resolvedOptions = mergeDefaults(options, defaultManageMetadataOptions)
	const photoInfo = await resolvePhotoIdentifier(identifier)

	let tagsToTarget: Array<keyof ImageTags> | undefined
	if (resolvedOptions.syncToTarget) {
		tagsToTarget = await cloneTags(
			photoInfo.original.filePath,
			targetFilePath,
			resolvedOptions.tagsToSync,
		)
	}

	let tagsToEdited: Array<keyof ImageTags> | undefined
	if (photoInfo.edited && resolvedOptions.syncToEdited) {
		tagsToEdited = await cloneTags(
			photoInfo.original.filePath,
			photoInfo.edited.filePath,
			resolvedOptions.tagsToSync,
		)
	}

	if (exportOptions !== undefined && resolvedOptions.writeAphexMetadata) {
		const aphexMetadata: AphexMetadata = {
			...exportResult,
			exportOptions,
			photoInfo,
		}

		await setTags(targetFilePath, { aphexMetadata })
	}

	let validationResult: undefined | ValidateTagsResult
	if (resolvedOptions.validate) {
		validationResult = await validateTags(targetFilePath)
	}

	const result: ManageMetadataResult = {
		photoInfo,
		tagsToEdited,
		tagsToTarget,
		validationResult,
	}

	return result
}
