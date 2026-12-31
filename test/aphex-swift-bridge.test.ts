import { execa } from 'execa'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
	aphexAlbumInfo,
	aphexExport,
	aphexPhotoInfo,
	interactiveSessionStart,
	interactiveSessionStop,
} from '../src/aphex-swift/cli-bridge'
import { getColorProfile } from '../src/utilities/image/color'
import { tempDirectoryFixture } from './utilities/temp-directory'

// Assumes your system library:
// Has one or more favorite photo
// One of the favorite photos has a title set

describe('aphex-swift-bridge', () => {
	it('gets album info', async () => {
		const albumInfo = await aphexAlbumInfo('/Recents')

		expect(albumInfo.length).toBe(1)

		expect(Object.keys(albumInfo.at(0)!)).toMatchInlineSnapshot(`
			[
			  "dateEnd",
			  "dateStart",
			  "estimatedAssetCount",
			  "path",
			  "subtype",
			  "title",
			  "type",
			  "uuid",
			]
		`)
	})

	it('gets photo info for album', { timeout: 60_000 }, async () => {
		const photoInfo = await aphexPhotoInfo('/Favorites')
		expect(photoInfo.length).toBeGreaterThan(0)
	})

	it('gets photo info for filename', { timeout: 60_000 }, async () => {
		// Get a representative photo filename
		const photoInfo = await aphexPhotoInfo('/Favorites')
		expect(photoInfo.length).toBeGreaterThan(0)
		const originalFilename = photoInfo.at(0)?.original.fileName
		expect(originalFilename).toBeDefined()

		// Make sure we can look it up
		const specificPhotoInfo = await aphexPhotoInfo(`/Favorites/${originalFilename}`)
		expect(specificPhotoInfo.length).toBe(1)
		expect(specificPhotoInfo.at(0)?.original.fileName).toBe(originalFilename)
	})

	it('gets photo info for uuid', { timeout: 60_000 }, async () => {
		// Get a representative photo filename
		const photoInfo = await aphexPhotoInfo('/Favorites')
		expect(photoInfo.length).toBeGreaterThan(0)
		const uuid = photoInfo.at(0)?.uuid
		expect(uuid).toBeDefined()

		// Make sure we can look it up
		const specificPhotoInfo = await aphexPhotoInfo(uuid!)
		expect(specificPhotoInfo.length).toBe(1)
		expect(specificPhotoInfo.at(0)?.uuid).toBe(uuid)
	})

	tempDirectoryFixture(
		'exports single photo by uuid',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			// Get a representative photo filename
			const photoInfo = await aphexPhotoInfo('/Favorites')
			expect(photoInfo.length).toBeGreaterThan(0)
			const uuid = photoInfo.at(0)?.uuid
			expect(uuid).toBeDefined()

			// Export it
			const exportReport = await aphexExport(uuid!, tempDirectory)
			expect(exportReport.length).toBe(1)
		},
	)

	tempDirectoryFixture(
		'renders single photo by uuid',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const photoInfo = await aphexPhotoInfo('/Favorites')
			expect(photoInfo.length).toBeGreaterThan(0)
			const uuid = photoInfo.at(0)?.uuid
			expect(uuid).toBeDefined()

			const exportReport = await aphexExport(uuid!, tempDirectory, {
				render: { bitDepth: 16, colorProfile: 'display-p3', format: 'tiff' },
			})
			expect(exportReport.length).toBe(1)
			expect(path.extname(exportReport.at(0)!)).toBe('.tiff')
		},
	)
})

describe('aphex-swift-bridge interactive session', () => {
	tempDirectoryFixture(
		'keeps replies matched to requests after a failure',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const [first, second] = await aphexPhotoInfo('/Favorites')
			expect(first).toBeDefined()
			expect(second).toBeDefined()

			await interactiveSessionStart()
			try {
				// A failing command with another one queued right behind it
				const [failed, queued] = await Promise.allSettled([
					aphexExport(first!.uuid, path.join(tempDirectory, 'missing-directory')),
					aphexPhotoInfo(second!.uuid),
				])

				expect(failed.status).toBe('rejected')
				expect(queued.status).toBe('fulfilled')
				expect(queued.status === 'fulfilled' && queued.value.at(0)?.uuid).toBe(second!.uuid)

				const next = await aphexPhotoInfo(first!.uuid)
				expect(next.at(0)?.uuid).toBe(first!.uuid)
			} finally {
				await interactiveSessionStop()
			}
		},
	)

	tempDirectoryFixture(
		'replaces a session that ends on its own, and carries on with waiting commands',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const [photoInfo] = await aphexPhotoInfo('/Favorites')
			expect(photoInfo).toBeDefined()

			async function getSessionProcessId(): Promise<number> {
				const { stdout } = await execa('pgrep', ['-P', String(process.pid), 'aphex-swift'])
				return Number(stdout.trim())
			}

			await interactiveSessionStart()
			try {
				// A session is only replaced once it has shown that it works
				await aphexPhotoInfo(photoInfo!.uuid)
				const firstProcessId = await getSessionProcessId()

				// One command under way and one waiting when the session dies
				const interrupted = aphexExport(photoInfo!.uuid, tempDirectory, {
					render: { format: 'png' },
				})
				const waiting = aphexPhotoInfo(photoInfo!.uuid)
				process.kill(firstProcessId, 'SIGKILL')

				const [interruptedResult, waitingResult] = await Promise.allSettled([interrupted, waiting])
				expect(interruptedResult.status).toBe('rejected')
				expect(waitingResult.status).toBe('fulfilled')
				expect(await getSessionProcessId()).not.toBe(firstProcessId)
			} finally {
				await interactiveSessionStop()
			}
		},
	)

	it('lets the process exit without stopping the session', { timeout: 60_000 }, async () => {
		const script = `
			import { aphexPhotoInfo, interactiveSessionStart } from './src/aphex-swift/cli-bridge'
			await interactiveSessionStart()
			await Promise.all([aphexPhotoInfo('/Favorites'), aphexPhotoInfo('/Favorites')])
			console.log('replied')
		`
		const { stdout } = await execa(
			'node',
			['--import', 'tsx', '--input-type=module', '--eval', script],
			{ timeout: 30_000 },
		)
		expect(stdout).toBe('replied')
	})

	it('keeps exiftool working once the session has stopped', { timeout: 60_000 }, async () => {
		const file = './test/assets/images/test-srgb-jpg.jpg'
		expect(await getColorProfile(file)).toBe('sRGB IEC61966-2.1')

		// Stopping a session ends exiftool too
		await interactiveSessionStart()
		await interactiveSessionStop()

		expect(await getColorProfile(file)).toBe('sRGB IEC61966-2.1')
	})

	tempDirectoryFixture(
		'passes arguments a shell would act on',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			const [photoInfo] = await aphexPhotoInfo('/Favorites')
			expect(photoInfo).toBeDefined()

			await interactiveSessionStart()
			try {
				// A leading hash would start a comment
				const exportReport = await aphexExport(photoInfo!.uuid, tempDirectory, {
					render: { background: '#ff8800', format: 'png' },
				})
				expect(exportReport.length).toBe(1)
			} finally {
				await interactiveSessionStop()
			}
		},
	)
})
