import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const pkg = JSON.parse(readFileSync(resolve(pluginDir, 'package.json'), 'utf8'))
const archive = resolve(pluginDir, 'dist', `${pkg.name}-${pkg.version}.zip`)
if (!existsSync(archive)) throw new Error(`package archive missing: ${archive}`)

function fail(message) {
  throw new Error(`verify-agent-migration-package: ${message}`)
}

const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
  .split(/\r?\n/u)
  .filter((entry) => entry !== '')
if (entries.length === 0) fail('archive is empty')
for (const entry of entries) {
  if (entry.endsWith('/')) fail(`directory entry is not allowed: ${entry}`)
  if (isAbsolute(entry) || /^[A-Za-z]:[\\/]/u.test(entry)) fail(`absolute path is not allowed: ${entry}`)
  if (entry.includes('\\')) fail(`backslash path is not allowed: ${entry}`)
  if (entry.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    fail(`unsafe path is not allowed: ${entry}`)
  }
}

const required = [
  'GUIDE.md',
  'LICENSE',
  'README.md',
  'assets/icon.png',
  'assets/icon.svg',
  'cordis.patch.yml',
  'lib/client.js',
  'lib/index.js',
  'package.json',
]
for (const path of required) {
  if (!entries.includes(path)) fail(`required file missing from archive: ${path}`)
}
const disallowedPrefixes = ['src/', 'tests/', 'scripts/', 'node_modules/', 'dist/', '.git/']
for (const entry of entries) {
  if (disallowedPrefixes.some((prefix) => entry.startsWith(prefix))) {
    fail(`development file leaked into archive: ${entry}`)
  }
}

const archivedPackage = JSON.parse(execFileSync('unzip', ['-p', archive, 'package.json'], { encoding: 'utf8' }))
if (archivedPackage.name !== pkg.name) fail(`package name mismatch: ${String(archivedPackage.name)} !== ${pkg.name}`)
if (archivedPackage.version !== pkg.version) fail(`package version mismatch: ${String(archivedPackage.version)} !== ${pkg.version}`)
if (archivedPackage.dsh?.wind?.pluginType !== 'tool') fail('dsh.wind.pluginType must be tool')
if (archivedPackage.dsh?.wind?.pluginId !== 'agent-migration') fail('dsh.wind.pluginId must be agent-migration')
if (archivedPackage.dsh?.wind?.skillGroup !== undefined) fail('official tool must not declare skillGroup')
if (archivedPackage.exports?.['./client']?.default !== './lib/client.js') fail('client export is missing')
if (archivedPackage.exports?.['.']?.default !== './lib/index.js') fail('host export is missing')

const bytes = statSync(archive).size
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
console.log(`verify-agent-migration-package: ${archive}`)
console.log(`entries=${entries.length} bytes=${bytes} sha256=${sha256} version=${pkg.version} pluginType=tool`)
