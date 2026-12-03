import { afterAll, beforeAll, describe, expect, vi } from 'vitest'
import type * as IndexModule from '../src/index'
import type * as SwiftRenderModule from '../src/pipeline/engines/swift-render'
import { getImageDimensions } from '../src/utilities/image/image'
import { getTags } from '../src/utilities/image/tags'
import { getSamplePhotoUuid } from './utilities/photos'
import { tempDirectoryFixture } from './utilities/temp-directory'

// Assumes your system library has an edited favorite photo, and that the
// Photos.app GUI can be scripted

let exportPhoto: typeof IndexModule.exportPhoto

// Every render fails, as it would after a macOS update that breaks the private
// APIs behind it. Test files share their modules, so the library is loaded
// again around the mock, and the mock is taken down afterwards.
beforeAll(async () => {
	vi.resetModules()
	vi.doMock('../src/pipeline/engines/swift-render', async (importOriginal) => ({
		...(await importOriginal<typeof SwiftRenderModule>()),
		exportViaSwiftRender: vi.fn().mockRejectedValue(new Error('Simulated render failure')),
	}))
	;({ exportPhoto } = await import('../src/index'))
})

afterAll(() => {
	vi.doUnmock('../src/pipeline/engines/swift-render')
	vi.resetModules()
})

// Leave the files in the Photos.app library alone
const baseOptions = {
	metadataOptions: { syncToEdited: false },
	processOptions: 'disabled',
} as const

describe('fallback to the photos gui when a render fails', () => {
	tempDirectoryFixture(
		'exports with the render options, and counts as up to date',
		{ timeout: 180_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			const options = {
				...baseOptions,
				exportOptions: {
					swiftRenderOptions: { format: 'tiff', maxWidth: 320, preserveAlpha: false },
				},
			} as const

			const first = await exportPhoto(uuid, tempDirectory, options)
			expect(first.results.exportResult).toEqual({
				exportDegraded: false,
				exportEngine: 'photos-gui',
			})
			expect(first.path.endsWith('.tiff')).toBe(true)
			const { width } = await getImageDimensions(first.path)
			expect(width).toBe(320)

			const { aphexMetadata } = await getTags(first.path)
			expect(aphexMetadata?.exportEngine).toBe('photos-gui')
			expect(aphexMetadata?.exportDegraded).toBe(false)

			const second = await exportPhoto(uuid, tempDirectory, options)
			expect(second.results.syncResult?.status).toBe('unchanged')
		},
	)

	tempDirectoryFixture(
		'exports again on the next sync if the gui could not match the render options',
		{ timeout: 180_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			// The export sheet has no JPEG quality between Medium and High
			const options = {
				...baseOptions,
				exportOptions: {
					swiftRenderOptions: { format: 'jpeg', preserveAlpha: false, quality: 0.6 },
				},
			} as const

			const first = await exportPhoto(uuid, tempDirectory, options)
			expect(first.results.exportResult).toEqual({
				exportDegraded: true,
				exportEngine: 'photos-gui',
			})

			const second = await exportPhoto(uuid, tempDirectory, options)
			expect(second.results.syncResult?.status).toBe('changed')
			expect(second.results.syncResult?.diffedVia).toBe('export-options')
		},
	)
})
