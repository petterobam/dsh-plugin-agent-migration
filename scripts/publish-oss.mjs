/** Delegate this official tool plugin's build/package/publish command to the repository publisher. */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const publisher = resolve(pluginDir, '..', 'scripts', 'publish-plugin-oss.mjs')
const result = spawnSync(process.execPath, [publisher, '--plugin', pluginDir, ...process.argv.slice(2)], {
  cwd: pluginDir,
  stdio: 'inherit',
})
if (result.error !== undefined) {
  console.error(result.error.message)
  process.exitCode = 1
} else {
  process.exitCode = result.status ?? 1
}
