import { describe, expect } from 'vitest'
import { exportPhoto } from '../src/index'
import { exportApplePhoto } from '../src/pipeline/image-export'
import { processPhotos } from '../src/pipeline/image-process'
import { getSamplePhotoUuid } from './utilities/photos'
import { tempDirectoryFixture } from './utilities/temp-directory'

describe('export via generic abstraction', () => {
	tempDirectoryFixture(
		'exports a specific photo using generic export abstraction without processing',
		{ timeout: 20_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(false, true)
			const result = await exportApplePhoto(uuid, tempDirectory)
			expect(Object.keys(result)).toMatchInlineSnapshot(`
				[
				  "exportEngine",
				  "exportOptions",
				  "path",
				  "photoInfo",
				]
			`)
		},
	)
})

describe('export engine selection', () => {
	tempDirectoryFixture(
		'renders edited photos by default',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			const result = await exportApplePhoto(uuid, tempDirectory)
			expect(result.exportEngine).toBe('swift-render')
			expect(result.path.endsWith('.png')).toBe(true)
		},
	)
})

describe('sync', () => {
	tempDirectoryFixture(
		'skips a photo already exported with the same options',
		{ timeout: 120_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			// Leave the files in the Photos.app library alone
			const options = {
				metadataOptions: { syncToEdited: false },
				processOptions: 'disabled',
			} as const

			const first = await exportPhoto(uuid, tempDirectory, options)
			const second = await exportPhoto(uuid, tempDirectory, options)
			const third = await exportPhoto(uuid, tempDirectory, {
				...options,
				exportOptions: { swiftRenderOptions: { maxWidth: 64 } },
			})

			expect(first.results.syncResult?.status).toBe('new')
			expect(second.results.syncResult?.status).toBe('unchanged')
			expect(second.path).toBe(first.path)
			expect(third.results.syncResult?.status).toBe('changed')
		},
	)
})

describe('export and process', () => {
	tempDirectoryFixture(
		'exports a specific photo using generic export abstraction without processing',
		{ timeout: 20_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(false, true)
			const { path } = await exportApplePhoto(uuid, tempDirectory)

			const processResult = await processPhotos([path], tempDirectory)
			console.log(processResult)
		},
	)
})
