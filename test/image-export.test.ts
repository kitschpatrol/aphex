import fse from 'fs-extra'
import path from 'node:path'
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
				  "exportDegraded",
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

	tempDirectoryFixture(
		'keeps an out-of-date export when exporting it again fails',
		{ timeout: 120_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			const options = {
				metadataOptions: { syncToEdited: false },
				processOptions: 'disabled',
			} as const

			const first = await exportPhoto(uuid, tempDirectory, options)

			// Out of date because the options changed, and bound to fail because
			// the new ones are invalid
			await expect(
				exportPhoto(uuid, tempDirectory, {
					...options,
					exportOptions: { swiftRenderOptions: { quality: 90 } },
				}),
			).rejects.toThrow('quality')

			expect(await fse.pathExists(first.path)).toBe(true)
		},
	)

	tempDirectoryFixture(
		'replaces an out-of-date export once the new one exists',
		{ timeout: 120_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(true)
			const options = {
				metadataOptions: { syncToEdited: false },
				processOptions: 'disabled',
			} as const

			const first = await exportPhoto(uuid, tempDirectory, options)

			// Same file name, so the new export takes the place of the old one
			const resized = await exportPhoto(uuid, tempDirectory, {
				...options,
				exportOptions: { swiftRenderOptions: { maxWidth: 64 } },
			})
			expect(resized.results.syncResult?.status).toBe('changed')
			expect(resized.path).toBe(first.path)
			expect(await fse.readdir(tempDirectory)).toEqual([path.basename(first.path)])

			// A different file name, so the old export has to be deleted
			const renamed = await exportPhoto(uuid, tempDirectory, {
				...options,
				exportOptions: { fileNameAppendUuidFragment: true },
			})
			expect(renamed.results.syncResult?.status).toBe('changed')
			expect(renamed.path).not.toBe(first.path)
			expect(await fse.readdir(tempDirectory)).toEqual([path.basename(renamed.path)])
		},
	)
})

describe('export and process', () => {
	tempDirectoryFixture(
		'exports a specific photo using generic export abstraction without processing',
		{ timeout: 20_000 },
		async ({ tempDirectory }) => {
			const uuid = await getSamplePhotoUuid(false, true)
			const { path: exportedPath } = await exportApplePhoto(uuid, tempDirectory)

			const processResult = await processPhotos([exportedPath], tempDirectory)
			console.log(processResult)
		},
	)
})
