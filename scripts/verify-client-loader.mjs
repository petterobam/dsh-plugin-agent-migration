/** Headless smoke for the single-file official tool client bundle. */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { TextDecoder, TextEncoder } from 'node:util'

const artifact = new URL('../lib/client.js', import.meta.url)
const source = readFileSync(artifact, 'utf8')
if (/\brequire\(["']\.\//u.test(source) || /\brequire\(`\.\//u.test(source)) {
  throw new Error('client artifact contains a relative chunk require')
}

const registrations = []
const window = { __ModuleLoader__: { load(registration) { registrations.push(registration) } } }
runInNewContext(source, {
  window,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
  atob: globalThis.atob,
  btoa: globalThis.btoa,
  crypto: globalThis.crypto,
  performance: globalThis.performance,
  setTimeout,
  clearTimeout,
  queueMicrotask,
}, { filename: artifact.pathname })

if (registrations.length !== 1) throw new Error(`client registered ${String(registrations.length)} modules`)
const [registration] = registrations
if (registration?.id !== 'dsh-plugin-agent-migration' || typeof registration.factory !== 'function') {
  throw new Error('client did not register the expected Loader module')
}
const reactSeed = {
  createContext: (initial) => ({ _currentValue: initial, Provider: () => null, Consumer: () => null }),
  memo: (component) => component,
  forwardRef: (component) => component,
  createElement: () => null,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useMemo: (factory) => factory(),
  useCallback: (fn) => fn,
  useRef: (initial) => ({ current: initial }),
}
const requested = new Set()
const stub = (specifier) => {
  requested.add(specifier)
  if (specifier === 'react') return reactSeed
  if (specifier === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: null }
  return {}
}
const exported = registration.factory(stub)
if (!requested.has('react') && !requested.has('react/jsx-runtime')) throw new Error('client did not request React')
if (typeof exported.apply !== 'function') throw new Error('client did not export apply()')
if (typeof exported.AgentMigrationView !== 'function') throw new Error('client did not bundle AgentMigrationView')
console.log(`verify-agent-migration-client-loader: registered one module, requires=${[...requested].sort().join(',')}`)
