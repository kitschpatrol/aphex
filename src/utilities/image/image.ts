import { execa } from 'execa'
import { imageSizeFromFile } from 'image-size/fromFile'
import type { ImageMimeType } from './mime'
import type { ImageTags } from './tags'
import { getSizeBytes } from '../file'
import { getColorProfile } from './color'
import { lookupImageMimeType } from './mime'
import { getTags } from './tags'

export type ImageInfo = {
	alpha: boolean
	colorProfile: string
	dimensionsPixels: { width: number; height: number }
	mime: ImageMimeType
	path: string
	sizeBytes: number
	tags: ImageTags
}

/**
 * Get all available information about an image
 */
export async function getImageInfo(imagePath: string): Promise<ImageInfo> {
	return {
		alpha: await hasAlpha(imagePath),
		colorProfile: await getColorProfile(imagePath),
		dimensionsPixels: await getImageDimensions(imagePath),
		mime: lookupImageMimeType(imagePath, true),
		path: imagePath,
		sizeBytes: await getSizeBytes(imagePath),
		tags: await getTags(imagePath),
	}
}

/**
 * Get the dimensions of an image
 */
export async function getImageDimensions(imagePath: string): Promise<{
	width: number
	height: number
}> {
	// Probably throws?
	const { width, height } = await imageSizeFromFile(imagePath)
	return { width, height }
}

const RAW_MIME_TYPES = new Set<ImageMimeType>(['arw', 'cr2', 'cr3', 'crw', 'dng', 'nef', 'pef'])

/**
 * Check if an image has transparency: an alpha channel in which at least one
 * pixel is not fully opaque
 */
export async function hasAlpha(imagePath: string): Promise<boolean> {
	const mime = lookupImageMimeType(imagePath, true)

	// Fast path, jpegs and camera raw files are never transparent. Raw files also
	// can't be inspected below unless ImageMagick has a raw delegate installed.
	if (mime === 'jpeg' || RAW_MIME_TYPES.has(mime)) {
		return false
	}

	// Medium path, check for alpha channel, not accurate for PSDs and TIFFs which might have multiple layers
	// (TODO tiff layer behavior not confirmed)
	if (mime !== 'psd' && mime !== 'tiff') {
		const { stdout: channelOutput } = await execa('identify', ['-format', '%[channels]', imagePath])
		if (!channelOutput.includes('rgba')) {
			return false
		}
	}

	// Slow path, check for transparency in the alpha channel
	try {
		// Imagemagick looks per-pixel, not just for presence of alpha channel
		// Maybe not 100% accurate???
		// const { stdout } = await execa('identify', ['-format', '%[opaque]', imagePath])

		// Alternate...
		// Flatten image onto a transparent background, then check alpha values
		const { stdout } = await execa('magick', [
			imagePath,
			'-background',
			'transparent',
			'-flatten',
			'-channel',
			'A',
			'-separate',
			'+channel',
			'-format',
			'%[fx:minima]',
			'info:',
		])

		const minAlpha = Number(stdout)
		return minAlpha < 1
	} catch (error) {
		throw new Error(`Error checking file: ${String(error)}`, { cause: error })
	}
}
