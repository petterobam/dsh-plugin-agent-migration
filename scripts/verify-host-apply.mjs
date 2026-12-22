/** Verify the packaged Host entry can be imported and registered without the workspace runtime. */
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const pluginDir = resolve(new URL('..', import.meta.url).pathname)
const pkg = JSON.parse(await readFile(join(pluginDir, 'package.json'), 'utf8'))
const archive = join(pluginDir, 'dist', `${pkg.name}-${pkg.version}.zip`)
const expectedPaths = [
  '/api/wind-buddy/agent-migration/health',
  '/api/wind-buddy/agent-migration/scan',
  '/api/wind-buddy/agent-migration/migrate',
  '/api/wind-buddy/agent-migration/repair-workspaces',
].sort()

const root = await mkdtemp(join(tmpdir(), 'agent-migration-host-apply-'))
try {
  execFileSync('unzip', ['-q', archive, '-d', root], { stdio: 'inherit' })
  const host = await import(pathToFileURL(join(root, 'lib/index.js')).href)

  // The panel must keep working while Buddy mounts its session services, so the
  // Host face may only hard-depend on the web server.
  const inject = [...host.inject].sort()
  if (inject.length !== 1 || inject[0] !== 'webServer') {
    throw new Error(`unexpected Host inject: ${JSON.stringify(host.inject)}`)
  }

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
    // Every session/workspace service is still mounting: the routes must exist
    // anyway, and the health route must report the missing services.
    get() {
      return undefined
    },
    logger: { info() {} },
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
  if (paths.length !== expectedPaths.length || paths.some((path, index) => path !== expectedPaths[index])) {
    throw new Error(`unexpected Host routes: ${JSON.stringify(paths)}`)
  }

  const health = routes.find((route) => route.path.endsWith('/health'))
  const response = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value },
    end(body) { this.body = body },
  }
  health.handler({
    method: 'GET',
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:12345', 'sec-fetch-site': 'same-origin' },
  }, response)
  const payload = JSON.parse(response.body)
  if (response.statusCode !== 200 || payload.ok !== true || payload.data.ready !== false) {
    throw new Error(`unexpected health response: ${response.statusCode} ${response.body}`)
  }
  if (!payload.data.missing.includes('sessionPersistence') || !payload.data.missing.includes('workspaceRegistry')) {
    throw new Error(`health did not report missing services: ${response.body}`)
  }

  for (const dispose of disposers.reverse()) dispose()
  console.log(`verify-agent-migration-host-apply: imported and registered ${paths.length} routes without session services`)
} finally {
  await rm(root, { recursive: true, force: true })
}
