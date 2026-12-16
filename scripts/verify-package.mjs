import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const archive = resolve(new URL('.', import.meta.url).pathname, '..', 'dist', `${pkg.name}-${pkg.version}.zip`)
if (!existsSync(archive)) throw new Error(`package archive missing: ${archive}`)
console.log(`verify-agent-migration-package: ${archive}`)
