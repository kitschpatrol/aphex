import path from 'node:path'

/**
 * "Root" of package or distribution folder e.g. Development:
 * /Users/mika/Code/aphex Production: /Users/mika/Code/aphex/dist
 */
export function getPackageBasePath(meta: ImportMeta): string {
	const { dirname } = meta
	return path.join(path.basename(dirname) === 'dist' ? dirname : '.')
}

/**
 * Asset directory path of package or distribution folder (Copied by tsdown)
 */
export function getPackageAssetsPath(meta: ImportMeta): string {
	const { dirname } = meta
	return path.join(path.basename(dirname) === 'dist' ? dirname : 'src', 'assets')
}

/**
 * Workers directory path of package or distribution folder (Copied by tsdown)
 */
export function getPackageWorkersPath(meta: ImportMeta): string {
	const { dirname } = meta
	return path.basename(dirname) === 'dist'
		? path.join(dirname, 'workers')
		: path.join(dirname, '..', 'workers')
}

/**
 * Binary directory path of package or distribution folder (Copied by native
 * build script)
 */
export function getPackageBinPath(meta: ImportMeta): string {
	const { dirname } = meta
	return path.join(path.basename(dirname) === 'dist' ? dirname : 'dist')
}
