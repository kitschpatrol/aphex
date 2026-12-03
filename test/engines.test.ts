import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { aphexPhotoInfo } from '../src/aphex-swift/cli-bridge'
import { exportViaAppleScript } from '../src/pipeline/engines/applescript'
import {
	exportViaAppleScriptGui,
	getAppleScriptGuiOptionsForRender,
} from '../src/pipeline/engines/applescript-gui'
import { exportViaFileSystem } from '../src/pipeline/engines/file-system'
import { exportViaSwiftPhotoKit } from '../src/pipeline/engines/swift-photokit'
import { exportViaSwiftRender } from '../src/pipeline/engines/swift-render'
import { visuallyIdentical } from '../src/utilities/image/compare'
import { getImageDimensions, hasAlpha } from '../src/utilities/image/image'
import {
	getSamplePhotoPermutations,
	getSamplePhotoUuid,
	getSampleTransparentPhotoUuid,
} from './utilities/photos'

describe('export engines', () => {
	it('exports via swift photokit', { timeout: 60_000 }, async () => {
		const uuids = await getSamplePhotoPermutations()
		const results: string[] = []
		for (const uuid of uuids) {
			results.push(await exportViaSwiftPhotoKit(uuid))
		}

		expect(results.length).toBe(4)
		await fs.rm(path.dirname(results[0]!), { recursive: true })
	})

	it('exports via swift render', { timeout: 120_000 }, async () => {
		const uuids = await getSamplePhotoPermutations()
		const results: string[] = []
		for (const uuid of uuids) {
			results.push(await exportViaSwiftRender(uuid, { format: 'png' }))
		}

		expect(results.length).toBe(4)
		for (const result of results) {
			expect(path.extname(result)).toBe('.png')
			await fs.rm(path.dirname(result), { recursive: true })
		}
	})

	it('scales down via swift render', { timeout: 120_000 }, async () => {
		const uuid = await getSamplePhotoUuid(true)
		const result = await exportViaSwiftRender(uuid, {
			format: 'jpeg',
			maxHeight: 256,
			maxWidth: 256,
		})

		const { width, height } = await getImageDimensions(result)
		expect(Math.max(width, height)).toBe(256)
		await fs.rm(path.dirname(result), { recursive: true })
	})

	it('rejects invalid swift render options before rendering', async () => {
		await expect(
			exportViaSwiftRender('00000000-0000-0000-0000-000000000000', { quality: 90 }),
		).rejects.toThrow('quality')
		await expect(
			exportViaSwiftRender('00000000-0000-0000-0000-000000000000', { background: 'orange' }),
		).rejects.toThrow('background')
		await expect(
			exportViaSwiftRender('00000000-0000-0000-0000-000000000000', { maxWidth: 0 }),
		).rejects.toThrow('maxWidth')
	})

	it('maps swift render options onto the photos gui export sheet', () => {
		const renderOptions = {
			background: undefined,
			bitDepth: 16,
			colorProfile: 'display-p3',
			format: 'tiff',
			includeLocation: true,
			includeMetadata: false,
			maxHeight: undefined,
			maxWidth: undefined,
			preserveAlpha: false,
			quality: 0.6,
		} as const

		// Quality is ignored for anything but JPEG
		expect(getAppleScriptGuiOptionsForRender(renderOptions)).toEqual({
			exact: true,
			options: {
				colorProfile: 'Display P3',
				includeLocation: true,
				includeMetadata: false,
				photoKind: 'TIFF',
				photoSize: 'Full Size',
				tiffBitDepth: 16,
			},
		})

		// One size limit maps exactly, as do two equal ones
		expect(getAppleScriptGuiOptionsForRender({ ...renderOptions, maxHeight: 600.9 })).toMatchObject(
			{
				exact: true,
				options: { maxSizeType: 'Height', maxSizeValue: 600, photoSize: 'Custom' },
			},
		)
		expect(
			getAppleScriptGuiOptionsForRender({ ...renderOptions, maxWidth: 800, maxHeight: 800 }),
		).toMatchObject({ exact: true, options: { maxSizeType: 'Dimension', maxSizeValue: 800 } })

		// Two different limits and an in-between JPEG quality only approximately
		expect(
			getAppleScriptGuiOptionsForRender({ ...renderOptions, maxWidth: 800, maxHeight: 600 }),
		).toMatchObject({ exact: false, options: { maxSizeType: 'Dimension', maxSizeValue: 600 } })
		expect(getAppleScriptGuiOptionsForRender({ ...renderOptions, format: 'jpeg' })).toMatchObject({
			exact: false,
			options: { jpegQuality: 'Medium', photoKind: 'JPEG' },
		})
		expect(
			getAppleScriptGuiOptionsForRender({ ...renderOptions, format: 'jpeg', quality: 0.75 }),
		).toMatchObject({ exact: true, options: { jpegQuality: 'High' } })
	})

	// Needs an edited favorite whose original has transparency, skipped otherwise
	it('handles transparency via swift render', { timeout: 120_000 }, async ({ skip }) => {
		const uuid = await getSampleTransparentPhotoUuid()
		if (uuid === undefined) {
			skip()
			return
		}

		const kept = await exportViaSwiftRender(uuid, { format: 'png', preserveAlpha: true })
		const onWhite = await exportViaSwiftRender(uuid, { format: 'png' })
		const onColor = await exportViaSwiftRender(uuid, { background: 'ff8800', format: 'png' })

		expect(await hasAlpha(kept)).toBe(true)
		expect(await hasAlpha(onWhite)).toBe(false)
		expect(await hasAlpha(onColor)).toBe(false)
		expect(await visuallyIdentical(onWhite, onColor)).toBe(false)

		for (const result of [kept, onWhite, onColor]) {
			await fs.rm(path.dirname(result), { recursive: true })
		}
	})

	// The whole point of the swift-render engine
	it('renders edited photos exactly like the photos gui', { timeout: 120_000 }, async () => {
		const uuid = await getSamplePhotoUuid(true)
		const rendered = await exportViaSwiftRender(uuid, { colorProfile: 'srgb', format: 'png' })
		const [exported] = await exportViaAppleScriptGui(uuid, {
			colorProfile: 'sRGB',
			includeLocation: false,
			includeMetadata: false,
			photoKind: 'PNG',
			photoSize: 'Full Size',
		})

		expect(exported).toBeDefined()
		expect(await visuallyIdentical(rendered, exported!)).toBe(true)

		await fs.rm(path.dirname(rendered), { recursive: true })
		await fs.rm(path.dirname(exported!), { recursive: true })
	})

	it('exports via file system', { timeout: 60_000 }, async () => {
		const uuids = await getSamplePhotoPermutations()
		const results: string[] = []
		for (const uuid of uuids) {
			results.push(await exportViaFileSystem(uuid))
		}

		expect(results.length).toBe(4)
		await fs.rm(path.dirname(results[0]!), { recursive: true })
	})

	it(
		'exports via applescript gui',
		{
			timeout: 120_000,
		},
		async () => {
			const uuids = await getSamplePhotoPermutations()
			const results: string[] = []
			for (const uuid of uuids) {
				results.push(...(await exportViaAppleScriptGui(uuid)))
			}

			expect(results.length).toBe(4)
			await fs.rm(path.dirname(results[0]!), { recursive: true })
		},
	)

	it(
		'rejects an unknown uuid via applescript gui',
		{
			timeout: 60_000,
		},
		async () => {
			await expect(exportViaAppleScriptGui('00000000-0000-0000-0000-000000000000')).rejects.toThrow(
				'No photo or album found',
			)
		},
	)

	it(
		'closes the export dialogs of a failed applescript gui export',
		{
			timeout: 120_000,
		},
		async () => {
			const uuid = await getSamplePhotoUuid(true)

			// A choice the export sheet doesn't have fails with the sheet, and one
			// of its menus, open
			await expect(
				// @ts-expect-error -- Invalid on purpose
				exportViaAppleScriptGui(uuid, { photoKind: 'BMP' }),
			).rejects.toThrow('BMP')

			// Which the next export would run into
			const result = await exportViaAppleScriptGui(uuid, { photoKind: 'PNG' })
			expect(result.length).toBe(1)

			await fs.rm(path.dirname(result[0]!), { recursive: true })
		},
	)

	it(
		'exports via applescript',
		{
			timeout: 120_000,
		},
		async () => {
			const uuids = await getSamplePhotoPermutations()
			const results: string[] = []
			for (const uuid of uuids) {
				results.push(await exportViaAppleScript(uuid))
			}

			expect(results.length).toBe(4)
			for (const result of results) {
				// Photos.app renders a JPEG whatever the original is
				await expect(fs.stat(result)).resolves.toBeDefined()
				expect(path.extname(result)).toBe('.jpeg')
				await fs.rm(path.dirname(result), { recursive: true })
			}
		},
	)

	it('exports originals via applescript', { timeout: 120_000 }, async () => {
		const uuid = await getSamplePhotoUuid(true)
		const [photoInfo] = await aphexPhotoInfo(uuid)
		const result = await exportViaAppleScript(uuid, true)

		const exported = await fs.readFile(result)
		const original = await fs.readFile(photoInfo!.original.filePath)
		expect(exported.equals(original)).toBe(true)

		await fs.rm(path.dirname(result), { recursive: true })
	})
})
