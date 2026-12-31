import type { ChildProcess } from 'node:child_process'
import is, { assert } from '@sindresorhus/is'
import { execa } from 'execa'
import { spawn } from 'node:child_process'
import { endExiftool } from '../utilities/exiftool'
import { ensureArray } from '../utilities/general'
import { getPackageBinPath } from '../utilities/paths'

// ─────────────────────────────────────────────────────────────────────────────
// Interactive Session Singleton
// ─────────────────────────────────────────────────────────────────────────────

type QueuedCommand = {
	command: string
	reject: (error: Error) => void
	resolve: (value: string) => void
}

type PendingRequest = QueuedCommand & { buffer: string }

// The types of a process's streams leave these out, and in Bun stdin lacks them
type ProcessHandle = Partial<Pick<ChildProcess, 'ref' | 'unref'>>

// Characters that mean nothing to a shell. Anything else could be expanded or cut
// short when the interactive session splits a command line back into arguments:
// a `$`, a `~`, a `*`, or a `#`, which starts a comment.
const SHELL_SAFE_REGEX = /^[\w\-.\/:=+,%@]+$/v

// How aphex-swift exits when it ends its own session, which it does after a
// render timed out that it has no way to stop (see `AbandonedRender` in
// PhotoRenderer.swift). By then it has reported the command that failed, and it
// has not run any command sent after that one.
const SESSION_RESTART_EXIT_CODE = 75

let interactiveProcess: ChildProcess | undefined
let currentRequest: PendingRequest | undefined
let commandQueue: QueuedCommand[] = []

// Sessions that were asked to stop, as opposed to ending on their own
const stoppedProcesses = new WeakSet<ChildProcess>()

// Sessions that keep Node.js running, because a command is under way
const busyProcesses = new WeakSet<ChildProcess>()

/**
 * Start an interactive session with aphex-swift. Commands will be sent to this
 * persistent process instead of spawning new ones.
 *
 * If the process ends on its own after it has answered a command, or to get rid
 * of a render that timed out, another one takes its place and carries on with
 * the commands that were waiting.
 *
 * An idle session doesn't keep Node.js running, and ends when Node.js exits.
 *
 * @throws {Error} If the session is already active or fails to start
 */
export async function interactiveSessionStart(): Promise<void> {
	if (interactiveProcess !== undefined) {
		throw new Error('Interactive session is already active')
	}

	spawnInteractiveProcess()

	// Wait a tick to ensure the process has started and checked Photos access
	await new Promise((resolve) => {
		setTimeout(resolve, 100)
	})
}

function spawnInteractiveProcess(): void {
	const child = spawn('./aphex-swift', ['interactive'], {
		cwd: getPackageBinPath(import.meta),
		stdio: ['pipe', 'pipe', 'pipe'],
	})
	interactiveProcess = child
	unrefProcess(child)

	// Whether this process ever answered a command, as a sign that it worked
	let hasResponded = false

	// Writing to a process that has just ended fails. That is dealt with when it
	// closes, so the error only has to be kept from going unhandled.
	child.stdin.on('error', () => undefined)

	// Handle stdout - accumulate data and try to parse JSON
	child.stdout.on('data', (data: Uint8Array) => {
		if (interactiveProcess !== child || currentRequest === undefined) {
			// No pending request, this shouldn't happen but ignore it
			return
		}

		currentRequest.buffer += data.toString()

		// Try to parse the buffer as complete JSON
		try {
			// Attempt to parse - if successful, we have a complete response
			JSON.parse(currentRequest.buffer)
			const response = currentRequest.buffer
			const request = currentRequest
			currentRequest = undefined
			hasResponded = true
			request.resolve(response)

			// Process next command in queue
			processNextCommand()
		} catch {
			// JSON incomplete, keep buffering
		}
	})

	// Handle stderr - treat as errors for the current request
	child.stderr.on('data', (data: Uint8Array) => {
		if (interactiveProcess !== child || currentRequest === undefined) {
			return
		}

		const error = new Error(data.toString().trim())
		const request = currentRequest
		currentRequest = undefined
		request.reject(error)
		processNextCommand()
	})

	// Handle process exit
	child.on('close', (code) => {
		if (interactiveProcess !== child) {
			return
		}

		interactiveProcess = undefined
		const interrupted = currentRequest
		currentRequest = undefined
		const error = new Error(`Interactive session exited with code ${code}`)

		// A process that never worked is not worth starting again. Without a
		// session, commands run in a process each and report what is wrong.
		const restart =
			!stoppedProcesses.has(child) && (hasResponded || code === SESSION_RESTART_EXIT_CODE)

		if (interrupted !== undefined) {
			if (restart && code === SESSION_RESTART_EXIT_CODE) {
				// Sent, but not run
				commandQueue.unshift(interrupted)
			} else {
				// May be what ended the process, so it is not tried again
				interrupted.reject(error)
			}
		}

		if (restart) {
			spawnInteractiveProcess()
			processNextCommand()
			return
		}

		// Reject all queued commands
		for (const queued of commandQueue) {
			queued.reject(error)
		}

		commandQueue = []
	})
}

/**
 * Get the parts of a process that can each keep Node.js running.
 */
function getProcessHandles(child: ChildProcess): ProcessHandle[] {
	return [child, child.stdin, child.stdout, child.stderr] as ProcessHandle[]
}

function refProcess(child: ChildProcess): void {
	// Bun counts repeated calls, so each `ref` needs exactly one `unref`
	if (busyProcesses.has(child)) {
		return
	}

	busyProcesses.add(child)
	for (const handle of getProcessHandles(child)) {
		handle.ref?.()
	}
}

function unrefProcess(child: ChildProcess): void {
	busyProcesses.delete(child)
	for (const handle of getProcessHandles(child)) {
		handle.unref?.()
	}
}

/**
 * Stop the interactive session if one is active.
 */
export async function interactiveSessionStop(): Promise<void> {
	if (interactiveProcess === undefined) {
		return
	}

	const processToStop = interactiveProcess
	stoppedProcesses.add(processToStop)

	// Send exit command
	processToStop.stdin?.write('exit\n')
	processToStop.stdin?.end()

	// Wait for process to exit
	await new Promise<void>((resolve) => {
		// Force kill after timeout
		const killTimeout = setTimeout(() => {
			processToStop.kill('SIGKILL')
			resolve()
		}, 1000)

		processToStop.on('close', () => {
			clearTimeout(killTimeout)
			resolve()
		})
	})

	interactiveProcess = undefined
	currentRequest = undefined
	commandQueue = []

	// Also clean up exiftool processes
	await endExiftool()
}

/**
 * Check if an interactive session is currently active
 */
export function isInteractiveSessionActive(): boolean {
	return interactiveProcess !== undefined
}

function processNextCommand(): void {
	if (currentRequest !== undefined || interactiveProcess === undefined) {
		return
	}

	const next = commandQueue.shift()
	if (next === undefined) {
		unrefProcess(interactiveProcess)
		return
	}

	refProcess(interactiveProcess)
	currentRequest = { ...next, buffer: '' }
	interactiveProcess.stdin?.write(next.command + '\n')
}

/**
 * Send a command to the interactive session and wait for the response
 */
async function executeInteractiveCommand(command: string): Promise<string> {
	if (interactiveProcess === undefined) {
		throw new Error('No interactive session active')
	}

	return new Promise((resolve, reject) => {
		commandQueue.push({ command, reject, resolve })
		processNextCommand()
	})
}

/**
 * Escape and join arguments into a single command string for interactive mode.
 * Any argument that isn't plainly safe is wrapped in single quotes, which a
 * shell takes literally.
 */
function escapeCommand(args: string[]): string {
	return args
		.map((arg) => (SHELL_SAFE_REGEX.test(arg) ? arg : `'${arg.replaceAll("'", String.raw`'\''`)}'`))
		.join(' ')
}

/**
 * One of the image files Photos.app keeps for a photo, as reported by
 * aphex-swift.
 */
export type ResourceInfo = {
	/**
	 * Uniform type identifier, like `public.jpeg`.
	 */
	contentType: string
	/**
	 * The name the file had when it was imported. Edited files are always called
	 * something like `FullSizeRender.jpg`.
	 */
	fileName: string
	/**
	 * Absolute path of the file inside the Photos.app library.
	 */
	filePath: string
	/**
	 * In bytes.
	 */
	fileSize: number
	/**
	 * In pixels.
	 */
	height: number
	/**
	 * In pixels.
	 */
	width: number
}

/**
 * A photo in the Photos.app library, as reported by aphex-swift.
 */
export type PhotoInfo = {
	/**
	 * When the photo was taken.
	 */
	dateCreated: Date
	/**
	 * The most recent modification time of the photo's files in the library, not
	 * the modification date Photos.app shows.
	 */
	dateModified: Date
	/**
	 * The edited image Photos.app stored when the photo was last edited, a
	 * compressed JPEG or HEIC. Only present if the photo has edits.
	 */
	edited?: ResourceInfo
	favorite: boolean
	hidden: boolean
	/**
	 * The image as it was imported.
	 */
	original: ResourceInfo
	/**
	 * Only present if a title has been set in Photos.app.
	 */
	title?: string
	/**
	 * The photo's local identifier. It is unique to this copy of the library, so
	 * the same photo has a different one on another Mac.
	 */
	uuid: string
}

/**
 * An album in the Photos.app library, as reported by aphex-swift.
 */
export type AlbumInfo = {
	/**
	 * When the newest photo in the album was taken, if Photos.app knows.
	 */
	dateEnd?: Date
	/**
	 * When the oldest photo in the album was taken, if Photos.app knows.
	 */
	dateStart?: Date
	/**
	 * PhotoKit's estimate, which is not guaranteed to be exact.
	 */
	estimatedAssetCount: number
	/**
	 * The album's place in the folder hierarchy, like `/Folder/Album`.
	 */
	path: string
	/**
	 * Raw value of PhotoKit's `PHAssetCollectionSubtype`.
	 */
	subtype: number
	title: string
	/**
	 * Raw value of PhotoKit's `PHAssetCollectionType`.
	 */
	type: number
	/**
	 * The album's local identifier, unique to this copy of the library.
	 */
	uuid: string
}

/**
 * Runtime type guard for ResourceInfo
 */
export function isResourceInfo(value: unknown): value is ResourceInfo {
	if (!is.plainObject(value)) {
		return false
	}

	const object = value
	return (
		is.string(object.contentType) &&
		is.string(object.fileName) &&
		is.string(object.filePath) &&
		is.number(object.fileSize) &&
		is.number(object.height) &&
		is.number(object.width)
	)
}

/**
 * Runtime type guard for PhotoInfo
 */
export function isPhotoInfo(value: unknown): value is PhotoInfo {
	if (!is.plainObject(value)) {
		return false
	}

	const object = value

	// Required fields
	if (
		!is.string(object.uuid) ||
		!is.boolean(object.favorite) ||
		!is.boolean(object.hidden) ||
		!isResourceInfo(object.original) ||
		!is.date(object.dateCreated) ||
		!is.date(object.dateModified)
	) {
		return false
	}

	// Optional fields
	if (
		(object.title !== undefined && !is.string(object.title)) ||
		(object.edited !== undefined && !isResourceInfo(object.edited))
	) {
		return false
	}

	return true
}

/**
 * Runtime type guard for PhotoInfo array
 */
export function isPhotoInfoArray(value: unknown): value is PhotoInfo[] {
	return is.array(value) && value.every((element) => isPhotoInfo(element))
}

/**
 * Runtime type guard for AlbumInfo
 */
export function isAlbumInfo(value: unknown): value is AlbumInfo {
	if (!is.plainObject(value)) {
		return false
	}

	const object = value

	if (
		!is.string(object.uuid) ||
		!is.number(object.type) ||
		!is.number(object.subtype) ||
		!is.number(object.estimatedAssetCount) ||
		!is.string(object.title) ||
		!is.string(object.path)
	) {
		return false
	}

	if (
		(object.dateStart !== undefined && !is.date(object.dateStart)) ||
		(object.dateEnd !== undefined && !is.date(object.dateEnd))
	) {
		return false
	}

	return true
}

/**
 * Assert that a value is a PhotoInfo
 */
export function assertPhotoInfo(value: unknown): asserts value is PhotoInfo {
	if (!isPhotoInfo(value)) {
		throw new Error('Invalid PhotoInfo object')
	}
}

/**
 * Assert that a value is an array of PhotoInfo
 */
export function assertPhotoInfoArray(value: unknown): asserts value is PhotoInfo[] {
	if (!isPhotoInfoArray(value)) {
		throw new Error('Invalid PhotoInfo array')
	}
}

/**
 * Assert that a value is an AlbumInfo
 */
export function assertAlbumInfo(value: unknown): asserts value is AlbumInfo {
	if (!isAlbumInfo(value)) {
		throw new Error('Invalid AlbumInfo object')
	}
}

/**
 * Runtime type guard for AlbumInfo array
 */
export function isAlbumInfoArray(value: unknown): value is AlbumInfo[] {
	return is.array(value) && value.every((element) => isAlbumInfo(element))
}

/**
 * Assert that a value is an AlbumInfo array
 */
export function assertAlbumInfoArray(value: unknown): asserts value is AlbumInfo[] {
	if (!isAlbumInfoArray(value)) {
		throw new Error('Invalid AlbumInfo array')
	}
}

/**
 * Look up photos in the Photos.app library.
 *
 * @param identifiers Photo UUIDs, paths like `Album/Title` or
 *   `Album/IMG_1234.jpeg`, or album UUIDs and paths, which stand for every
 *   photo in the album.
 * @param caseSensitive Whether titles, file names, and album paths have to
 *   match exactly.
 *
 * @returns One entry per photo found. Empty if no identifiers are passed.
 * @throws {Error} If nothing matches, or the command fails.
 */
export async function aphexPhotoInfo(
	identifiers: string | string[],
	caseSensitive = false,
): Promise<PhotoInfo[]> {
	const identifiersArray = ensureArray(identifiers)
	if (identifiersArray.length === 0) {
		return []
	}

	const args = ['photo-info', ...identifiersArray, ...(caseSensitive ? ['--case-sensitive'] : [])]

	let stdout: string
	if (isInteractiveSessionActive()) {
		stdout = await executeInteractiveCommand(escapeCommand(args))
	} else {
		const result = await execa('./aphex-swift', args, {
			cwd: getPackageBinPath(import.meta),
		})
		stdout = result.stdout
	}

	try {
		const output: unknown = JSON.parse(stdout, dateReviver)
		assertPhotoInfoArray(output)
		return output
	} catch {
		throw new Error(`Error fetching photos: ${stdout}`)
	}
}

/**
 * Look up albums in the Photos.app library.
 *
 * @param identifiers Album UUIDs, or paths like `Album` or `Folder/Album`.
 * @param caseSensitive Whether album paths have to match exactly.
 *
 * @returns One entry per album found. Empty if no identifiers are passed.
 * @throws {Error} If nothing matches, or the command fails.
 */
export async function aphexAlbumInfo(
	identifiers: string | string[],
	caseSensitive = false,
): Promise<AlbumInfo[]> {
	const identifiersArray = ensureArray(identifiers)
	if (identifiersArray.length === 0) {
		return []
	}

	const args = ['album-info', ...identifiersArray, ...(caseSensitive ? ['--case-sensitive'] : [])]

	let stdout: string
	if (isInteractiveSessionActive()) {
		stdout = await executeInteractiveCommand(escapeCommand(args))
	} else {
		const result = await execa('./aphex-swift', args, {
			cwd: getPackageBinPath(import.meta),
		})
		stdout = result.stdout
	}

	try {
		const output: unknown = JSON.parse(stdout, dateReviver)
		assertAlbumInfoArray(output)
		return output
	} catch {
		throw new Error(`Error fetching album info: ${stdout}`)
	}
}

/**
 * Options for re-rendering a photo with its edits at full quality, the way File
 * → Export does in Photos.app. Mirrors the `aphex export --format` flags.
 */
export type AphexRenderOptions = {
	/**
	 * Flatten the transparency of photos that have any onto this sRGB color
	 * instead of white, as six hexadecimal digits like `ff8800`. Can't be
	 * combined with `preserveAlpha`.
	 */
	background?: string
	/**
	 * Bits per channel. Only applies to `tiff`.
	 */
	bitDepth?: 8 | 16
	/**
	 * `original` keeps the color space the edit renders in. `most-compatible` is
	 * Display P3 tagged with Apple's backwards compatible sharing profile.
	 */
	colorProfile?: 'adobe-rgb' | 'display-p3' | 'most-compatible' | 'original' | 'srgb'
	/**
	 * File format to render to. PNG and TIFF are lossless.
	 */
	format: 'heic' | 'jpeg' | 'png' | 'tiff'
	/**
	 * Keep location metadata in the file.
	 */
	includeLocation?: boolean
	/**
	 * Write the title, caption, and keywords from the library into the file.
	 */
	includeMetadata?: boolean
	/**
	 * Scale down to fit this height in pixels. Never scales up.
	 */
	maxHeight?: number
	/**
	 * Scale down to fit this width in pixels. Never scales up.
	 */
	maxWidth?: number
	/**
	 * Keep the transparency of photos that have any, where Photos.app flattens it
	 * onto white. Only applies to `png` and `tiff`.
	 */
	preserveAlpha?: boolean
	/**
	 * JPEG quality from 0 to 1. Only applies to `jpeg`.
	 */
	quality?: number
}

const LEADING_HASH_REGEX = /^#/v

function getRenderArguments(options: AphexRenderOptions): string[] {
	const {
		background,
		bitDepth,
		colorProfile,
		format,
		includeLocation,
		includeMetadata,
		maxHeight,
		maxWidth,
		preserveAlpha,
		quality,
	} = options

	const canHoldAlpha = format === 'png' || format === 'tiff'

	return [
		'--format',
		format,
		...(colorProfile === undefined ? [] : ['--color-profile', colorProfile]),
		...(quality !== undefined && format === 'jpeg' ? ['--quality', String(quality)] : []),
		...(bitDepth !== undefined && format === 'tiff' ? ['--bit-depth', String(bitDepth)] : []),
		// Whole pixels only. Rounding down keeps the result within the limit.
		...(maxWidth === undefined ? [] : ['--max-width', String(Math.floor(maxWidth))]),
		...(maxHeight === undefined ? [] : ['--max-height', String(Math.floor(maxHeight))]),
		...(includeMetadata === true ? ['--include-metadata'] : []),
		...(includeLocation === true ? ['--include-location'] : []),
		// A background wins, since the two can't be combined
		...(background === undefined
			? []
			: ['--background', background.replace(LEADING_HASH_REGEX, '')]),
		...(preserveAlpha === true && background === undefined && canHoldAlpha
			? ['--preserve-alpha']
			: []),
	]
}

export type AphexExportOptions = {
	/**
	 * Whether titles, file names, and album paths have to match exactly.
	 */
	caseSensitive?: boolean
	/**
	 * Always export original files, ignoring edits.
	 */
	originals?: boolean
	/**
	 * Re-render the photo and its edits at full quality, instead of copying the
	 * image file already stored in the library.
	 */
	render?: AphexRenderOptions
}

/**
 * Export photos from the Photos.app library to a directory with aphex-swift.
 *
 * By default this copies the image stored in the library: the original, or for
 * an edited photo, the edited image Photos.app saved.
 *
 * @param identifiers Photo or album identifiers, see `aphexPhotoInfo`.
 * @param destination An existing directory.
 *
 * @returns The paths of the exported files.
 * @throws {Error} If nothing could be exported, or the command fails.
 */
export async function aphexExport(
	identifiers: string | string[],
	destination: string,
	options: AphexExportOptions = {},
): Promise<string[]> {
	const { caseSensitive = false, originals = false, render } = options
	const identifiersArray = ensureArray(identifiers)
	if (identifiersArray.length === 0) {
		return []
	}

	const args = [
		'export',
		...identifiersArray,
		'--destination',
		destination,
		...(caseSensitive ? ['--case-sensitive'] : []),
		...(originals ? ['--originals'] : []),
		...(render === undefined ? [] : getRenderArguments(render)),
	]

	let stdout: string
	if (isInteractiveSessionActive()) {
		stdout = await executeInteractiveCommand(escapeCommand(args))
	} else {
		const result = await execa('./aphex-swift', args, {
			cwd: getPackageBinPath(import.meta),
		})
		stdout = result.stdout
	}

	try {
		const output: unknown = JSON.parse(stdout, dateReviver)
		assert.array<string>(output)
		return output
	} catch {
		throw new Error(`Error exporting: ${stdout}`)
	}
}

function dateReviver(key: string, value: unknown) {
	if (
		typeof value === 'string' &&
		['dateCreated', 'dateEnd', 'dateModified', 'dateStart'].includes(key)
	) {
		return value.length > 0 ? new Date(value) : undefined
	}

	return value
}
