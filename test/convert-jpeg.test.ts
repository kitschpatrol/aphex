import { imageSizeFromFile } from 'image-size/fromFile'
import { afterEach, describe, expect, vi } from 'vitest'
import { convertToJpeg } from '../src/utilities/image/convert'
import { tempDirectoryFixture } from './utilities/temp-directory'

const sourceImagePath = './test/assets/images/test-srgb-png.png'

afterEach(() => {
	vi.unstubAllEnvs()
})

describe('jpeg conversion', () => {
	// Assumes `brew install mozjpeg` in the default Homebrew prefix
	tempDirectoryFixture(
		'encodes with the mozjpeg in the homebrew prefix',
		{ timeout: 60_000 },
		async ({ tempDirectory }) => {
			vi.stubEnv('HOMEBREW_PREFIX', undefined)
			const result = await convertToJpeg(sourceImagePath, tempDirectory, 0.9, true)

			const { type } = await imageSizeFromFile(result)
			expect(type).toBe('jpg')
		},
	)

	// The libjpeg-turbo cjpeg on the PATH must not stand in for mozjpeg
	tempDirectoryFixture(
		'fails if mozjpeg is missing from the homebrew prefix',
		async ({ tempDirectory }) => {
			vi.stubEnv('HOMEBREW_PREFIX', tempDirectory)

			await expect(convertToJpeg(sourceImagePath, tempDirectory, 0.9, true)).rejects.toThrow(
				'brew install mozjpeg',
			)
		},
	)
})
