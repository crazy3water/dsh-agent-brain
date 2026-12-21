#!/usr/bin/env node
// Build script for the dsh-agent-brain plugin.
//
// Two artifacts are produced:
//   lib/index.js      — the host half, a plain ESM module the DSH loader imports.
//   client/client.js  — the browser half, wrapped in the `window.__ModuleLoader__`
//                       shell the Web GUI's client-module loader expects.
//
// The browser half is bundled as CommonJS on purpose: inside the loader factory
// a local `module`/`exports` pair is provided, and every `require("react")` call
// stays a runtime call into the GUI's own React instance.
import { build, context } from 'esbuild'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const watch = process.argv.includes('--watch')
const dev = watch || process.argv.includes('--dev')

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  logLevel: 'info',
  minify: !dev,
}

const hostOptions = {
  ...shared,
  entryPoints: [resolve(root, 'src/host/index.ts')],
  outfile: resolve(root, 'lib/index.js'),
  // The published plugin must have no runtime dependency at all: every
  // `@deepseek-ai/*` import is type-only in the source and is erased here.
  external: ['@deepseek-ai/*'],
}

const clientOptions = {
  ...shared,
  platform: 'browser',
  format: 'cjs',
  target: ['es2022'],
  entryPoints: [resolve(root, 'src/client/index.tsx')],
  outfile: resolve(root, 'client/client.js'),
  external: ['react', 'react-dom', 'react-dom/client'],
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  tsconfigRaw: {
    compilerOptions: {
      jsx: 'transform',
      jsxFactory: 'React.createElement',
      jsxFragment: 'React.Fragment',
      target: 'es2022',
      useDefineForClassFields: false,
    },
  },
  banner: {
    js: 'var React = require("react");',
  },
}

async function wrapClient() {
  const { readFile } = await import('node:fs/promises')
  const raw = await readFile(resolve(root, 'client/client.js'), 'utf8')
  const body = raw.replace(/^\/\/# sourceMappingURL=.*$/m, '').trimEnd()
  const wrapped = `window.__ModuleLoader__.load({
  id: "dsh-agent-brain",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${body}

    return module.exports;
  }
});
`
  await writeFile(resolve(root, 'client/client.js'), wrapped, 'utf8')
}

async function main() {
  await rm(resolve(root, 'lib'), { recursive: true, force: true })
  await rm(resolve(root, 'client'), { recursive: true, force: true })
  await mkdir(resolve(root, 'lib'), { recursive: true })
  await mkdir(resolve(root, 'client'), { recursive: true })

  if (watch) {
    const hostCtx = await context(hostOptions)
    const clientCtx = await context(clientOptions)
    await hostCtx.watch()
    await clientCtx.watch()
    console.log('[dsh-agent-brain] watching…')
    return
  }

  await build(hostOptions)
  await build(clientOptions)
  await wrapClient()
  console.log('[dsh-agent-brain] build complete')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
