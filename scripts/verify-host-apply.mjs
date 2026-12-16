/** Verify the packaged Host entry can be imported and registered without the workspace runtime. */
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = resolve(new URL('..', import.meta.url).pathname)
const pkg = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))
const archive = join(pluginDir, 'dist', `${pkg.name}-${pkg.version}.zip`)
const root = await mkdtemp(join(tmpdir(), 'agent-migration-host-apply-'))
try {
  execFileSync('unzip', ['-q', archive, '-d', root], { stdio: 'inherit' })
  const host = await import(pathToFileURL(join(root, 'lib/index.js')).href)
  const routes = []
  const disposers = []
  const registration = {
    id: 'agent-migration-test',
    apply(ctx) {
      host.apply(ctx)
    },
  }
  const ctx = {
    effect(register) {
      const dispose = register()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    get(name) {
      if (name === 'sessionPersistence') return { async stat() {}, async create() { throw new Error('not used') } }
      if (name === 'workspaceRegistry') return { async create() { throw new Error('not used') } }
      if (name === 'sessions') return undefined
      return undefined
    },
    webServer: {
      port: 12345,
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }
  registration.apply(ctx)
  const paths = routes.map((route) => route.path).sort()
  if (paths.length !== 2 || !paths.includes('/api/wind-buddy/agent-migration/scan') || !paths.includes('/api/wind-buddy/agent-migration/migrate')) {
    throw new Error(`unexpected Host routes: ${JSON.stringify(paths)}`)
  }
  for (const dispose of disposers.reverse()) dispose()
  console.log(`verify-agent-migration-host-apply: imported and registered ${paths.length} routes`)
} finally {
  await rm(root, { recursive: true, force: true })
}
