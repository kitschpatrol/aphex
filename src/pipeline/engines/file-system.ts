import fse from 'fs-extra'
import path from 'node:path'
import type { PhotoInfo } from '../../aphex-swift/cli-bridge'
import { aphexPhotoInfo, isPhotoInfo } from '../../aphex-swift/cli-bridge'
import { getTempDirectory } from '../../utilities/file'

/**
 * Export a photo by copying its file straight out of the Photos.app library
 * folder: the edited image if the photo has edits, the original otherwise.
 *
 * @returns The path of the copy, in a new temporary directory. Move it and
 *   remove the directory afterwards.
 */
export async function exportViaFileSystem(
	photoUuid: PhotoInfo | string,
	forceOriginal = false,
): Promise<string> {
	const [photoInfo] = isPhotoInfo(photoUuid) ? [photoUuid] : await aphexPhotoInfo(photoUuid)

	if (photoInfo === undefined) {
		throw new Error(
			`No photo info found for UUID "${isPhotoInfo(photoUuid) ? photoUuid.uuid : photoUuid}"`,
		)
	}

	const { edited, original } = photoInfo

	const tempDirectory = await getTempDirectory('engine', 'file-system')

	if (forceOriginal || edited === undefined) {
		const destinationPath = path.join(tempDirectory, original.fileName)
		await fse.copy(original.filePath, destinationPath, {
			overwrite: true,
		})

		return destinationPath
	}

	const destinationPath = path.join(tempDirectory, edited.fileName)
	await fse.copy(edited.filePath, destinationPath, {
		overwrite: true,
	})

	return destinationPath
}
