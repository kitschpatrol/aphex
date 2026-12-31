import { execa } from 'execa'
import fse from 'fs-extra'
import path from 'node:path'
import { getTempDirectory } from '../../utilities/file'
import { lookupImageMimeType } from '../../utilities/image/mime'

// @case-police-ignore appleScript

// https://github.com/RhetTbull/PhotoScript/blob/0501c48d9e56a1bdd840abf8166d3cd9da120953/photoscript/__init__.py#L32
const UUID_SUFFIX_PHOTO = '/L0/001'
// const UUID_SUFFIX_ALBUM = '/L0/040'
// const UUID_SUFFIX_FOLDER = '/L0/020'

function escapeForAppleScript(text: string): string {
	return text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

/**
 * Export a photo with the `export` command of the Photos.app AppleScript
 * dictionary.
 *
 * Photos.app decides what comes out: a JPEG it renders from the photo and its
 * edits, or with `forceOriginal`, the original file as it was imported.
 *
 * @param photoUuid - UUID of the photo to export
 * @param forceOriginal - Whether to export the original file, ignoring edits
 *
 * @returns The path of the exported file, in a new temporary directory. Move it
 *   and remove the directory afterwards.
 */
export async function exportViaAppleScript(
	photoUuid: string,
	forceOriginal = false,
): Promise<string> {
	const tempDirectory = await getTempDirectory('engine', 'applescript')

	// The parameter is named "using originals". Plain "with originals" compiles,
	// but Photos.app ignores it and renders a JPEG regardless.
	const exportFlag = forceOriginal ? 'with using originals' : 'without using originals'

	const escapedUuid = escapeForAppleScript(`${photoUuid}${UUID_SUFFIX_PHOTO}`)
	const escapedDirectory = escapeForAppleScript(tempDirectory)

	// AppleScript to export photo using Photos app dictionary
	const appleScript = `
    tell application "Photos"
      -- Get the media item directly, a "whose" filter goes through the whole library
      set targetPhoto to media item id "${escapedUuid}"

      -- Export the photo to temp directory
      export {targetPhoto} to POSIX file "${escapedDirectory}" ${exportFlag}
    end tell
  `

	try {
		await execa('osascript', ['-e', appleScript])
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error)
		throw new Error(`Failed to export photo via AppleScript: ${errorMessage}`, { cause: error })
	}

	// Photos.app names the file itself, for example swapping the original
	// extension for ".jpeg" when it renders, so look at what it wrote instead of
	// predicting the name. A Live Photo's original also comes with a video.
	const entries = await fse.readdir(tempDirectory)
	const images = entries.filter((name) => lookupImageMimeType(name) !== undefined)
	const [exportedFileName] = images

	if (exportedFileName === undefined || images.length > 1) {
		throw new Error(
			`Expected the AppleScript export of photo "${photoUuid}" to produce one image, but found ${String(images.length)}: ${JSON.stringify(entries)}`,
		)
	}

	return path.join(tempDirectory, exportedFileName)
}
