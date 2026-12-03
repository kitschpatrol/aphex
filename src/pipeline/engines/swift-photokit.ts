import { aphexExport } from '../../aphex-swift/cli-bridge'
import { getTempDirectory } from '../../utilities/file'

/**
 * Export a photo by asking PhotoKit for the image stored in the library, via
 * the aphex-swift command line tool. That is the untouched original, or for an
 * edited photo, the compressed image Photos.app saved with the edit.
 *
 * @returns The path of the file, in a new temporary directory. Move it and
 *   remove the directory afterwards.
 */
export async function exportViaSwiftPhotoKit(photoUuid: string): Promise<string> {
	const tempDirectory = await getTempDirectory('engine', 'swift-photokit')
	const [result] = await aphexExport(photoUuid, tempDirectory)

	if (result === undefined) {
		throw new Error(`Export via PhotoKit returned no files for photo "${photoUuid}"`)
	}

	return result
}
