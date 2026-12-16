import { defineConfig } from 'tsdown'

const PACKAGE_NAME = 'dsh-plugin-agent-migration'

export default defineConfig([
  {
    name: PACKAGE_NAME,
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
  },
  {
    name: `${PACKAGE_NAME}/client`,
    entry: { client: 'src/client/index.ts' },
    tsconfig: 'tsconfig.client.json',
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
    minify: true,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-slots'],
    noExternal: (id: string) => !id.startsWith('@deepseek-ai/'),
    outputOptions: {
      entryFileNames: 'client.js',
      codeSplitting: false,
      banner: `globalThis.__dshProcess ??= { env: { NODE_ENV: 'production' }, browser: true, version: 'v0.0.0', argv: [], nextTick: globalThis.queueMicrotask?.bind(globalThis) ?? ((fn) => Promise.resolve().then(fn)), emit() {}, stdout: {}, stderr: {}, stdin: {}, getBuiltinModule() { return {}; } }; window.__ModuleLoader__.load({ id: ${JSON.stringify(PACKAGE_NAME)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
