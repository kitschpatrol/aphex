import type { PartialDeep } from 'type-fest'
import type { AphexRenderOptions } from '../../aphex-swift/cli-bridge'
import { aphexExport } from '../../aphex-swift/cli-bridge'
import { mergeDefaults } from '../../utilities/defaults'
import { getTempDirectory } from '../../utilities/file'

/**
 * Options for the `swift-render` engine. These cover the same ground as the
 * Photos.app export sheet, see `ExportViaAppleScriptGuiOptions`.
 */
export type ExportViaSwiftRenderOptions = Required<
	Omit<AphexRenderOptions, 'background' | 'maxHeight' | 'maxWidth'>
> & {
	/**
	 * Flatten the transparency of photos that have any onto this sRGB color, as
	 * six hexadecimal digits like `ff8800`. `undefined` flattens onto white, like
	 * Photos.app, unless `preserveAlpha` is set.
	 */
	background: string | undefined
	/**
	 * Scale down to fit this height in pixels. `undefined` leaves the height
	 * unconstrained.
	 */
	maxHeight: number | undefined
	/**
	 * Scale down to fit this width in pixels. `undefined` leaves the width
	 * unconstrained.
	 */
	maxWidth: number | undefined
}

/** Equivalent to what the Photos.app export sheet starts out with */
const defaultExportViaSwiftRenderOptions: ExportViaSwiftRenderOptions = {
	background: undefined,
	bitDepth: 8,
	colorProfile: 'most-compatible',
	format: 'jpeg',
	includeLocation: true,
	includeMetadata: true,
	maxHeight: undefined,
	maxWidth: undefined,
	preserveAlpha: false,
	quality: 0.75,
}

/**
 * Export a photo by re-rendering it, and any edits made to it in Photos.app, at
 * full quality via the aphex-swift command line tool.
 *
 * This produces the same pixels as File → Export in Photos.app without
 * automating its GUI, where the other engines return the compressed image that
 * Photos.app saved when the photo was edited. It can also keep transparency,
 * which Photos.app flattens onto white. It relies on private Photos APIs, so it
 * can stop working after a macOS update.
 *
 * @returns The path of the rendered file, in a new temporary directory. Move it
 *   and remove the directory afterwards.
 */
export async function exportViaSwiftRender(
	photoUuid: string,
	options?: PartialDeep<ExportViaSwiftRenderOptions>,
): Promise<string> {
	const tempDirectory = await getTempDirectory('engine', 'swift-render')
	const { background, maxHeight, maxWidth, ...rest } = mergeDefaults(
		options,
		defaultExportViaSwiftRenderOptions,
	)

	const [result] = await aphexExport(photoUuid, tempDirectory, {
		render: { ...rest, background, maxHeight, maxWidth },
	})

	if (result === undefined) {
		throw new Error(`Export via render returned no files for photo "${photoUuid}"`)
	}

	return result
}
