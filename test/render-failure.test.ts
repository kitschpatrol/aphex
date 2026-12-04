import fs from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, vi } from 'vitest'
import type * as IndexModule from '../src/index'
import type * as AppleScriptGuiModule from '../src/pipeline/engines/applescript-gui'
import type * as SwiftRenderModule from '../src/pipeline/engines/swift-render'
import { getSamplePhotoUuid } from './utilities/photos'
import { tempDirectoryFixture } from './utilities/temp-directory'

// Assumes your system library has an edited favorite photo

const RENDER_FAILURE_REGEX = /^Rendering photo ".+" failed: Simulated render failure$/v

let exportPhoto: typeof IndexModule.exportPhoto
const exportViaAppleScriptGui = vi.fn<typeof AppleScriptGuiModule.exportViaAppleScriptGui>()

// Every render fails, as it would after a macOS update that breaks the private
// APIs behind it. Test files share their modules, so the library is loaded
// again around the mocks, and the mocks are taken down afterwards.
beforeAll(async () => {
	vi.resetModules()
	vi.doMock('../src/pipeline/engines/swift-render', async (importOriginal) => ({
		...(await importOriginal<typeof SwiftRenderModule>()),
		exportViaSwiftRender: vi.fn().mockRejectedValue(new Error('Simulated render failure')),
	}))
	vi.doMock('../src/pipeline/engines/applescript-gui', async (importOriginal) => ({
		...(await importOriginal<typeof AppleScriptGuiModule>()),
		exportViaAppleScriptGui,
	}))
	;({ exportPhoto } = await import('../src/index'))
})

afterAll(() => {
	vi.doUnmock('../src/pipeline/engines/swift-render')
	vi.doUnmock('../src/pipeline/engines/applescript-gui')
	vi.resetModules()
})

describe('a failed render', () => {
	tempDirectoryFixture(
		'fails the export without trying the photos gui',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)

			await expect(
				exportPhoto(uuid, tempDirectory, {
					// Leave the files in the Photos.app library alone
					metadataOptions: { syncToEdited: false },
					processOptions: 'disabled',
				}),
			).rejects.toThrow(RENDER_FAILURE_REGEX)

			expect(exportViaAppleScriptGui).not.toHaveBeenCalled()
			expect(await fs.readdir(tempDirectory)).toEqual([])
		},
	)
})
