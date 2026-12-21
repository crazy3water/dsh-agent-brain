/**
 * The package itself: the manifest, the files it ships and the two halves.
 *
 * A DSH plugin is installed from npm, so the manifest is part of the product:
 * a missing file in `files` or a broken export is a broken install.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

/** True when a manifest path points at something that exists. */
function manifestPathExists(path) {
  if (typeof path !== 'string') return true
  if (path.includes('*')) return true
  return existsSync(resolve(root, path.replace(/^\.\//, '')))
}

test('the manifest identifies the plugin', () => {
  assert.equal(manifest.name, 'dsh-agent-brain')
  assert.equal(manifest.version, '0.1.0')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.private, undefined, 'the package is published')
  assert.match(manifest.description, /identity/i)
})

test('the manifest points at the npmjs registry', () => {
  assert.equal(manifest.publishConfig.registry, 'https://registry.npmjs.org/')
  assert.equal(manifest.publishConfig.access, 'public')
})

test('the manifest points at the GitHub repository', () => {
  assert.match(manifest.repository.url, /github\.com\/crazy3water\/dsh-agent-brain/)
  assert.match(manifest.bugs.url, /github\.com\/crazy3water\/dsh-agent-brain\/issues/)
  assert.match(manifest.homepage, /github\.com\/crazy3water\/dsh-agent-brain/)
})

test('every file the manifest promises exists', () => {
  for (const entry of manifest.files) {
    assert.ok(existsSync(resolve(root, entry)), `${entry} is missing from the repository`)
  }
})

test('every literal export target exists', () => {
  const targets = [manifest.main, manifest.icon, manifest.types]
  for (const value of Object.values(manifest.exports ?? {})) {
    if (typeof value === 'string') targets.push(value)
    else if (value && typeof value === 'object') targets.push(...Object.values(value))
  }

  for (const target of targets) {
    assert.ok(
      manifestPathExists(target),
      `the export target ${target} does not exist in the package`,
    )
  }
})

test('the bundle patch carries the same name as the package', () => {
  const patch = readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /name:\s*'dsh-agent-brain'/)
  assert.match(patch, /- insert:/)
})

test('the locales carry the same keys', () => {
  const en = JSON.parse(readFileSync(resolve(root, 'locale', 'en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(resolve(root, 'locale', 'zh.json'), 'utf8'))

  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const key of Object.keys(en)) {
    assert.equal(typeof en[key], typeof zh[key], `${key} has a different shape in the two locales`)
  }
  for (const locale of [en, zh]) {
    assert.ok(locale.meta.title, 'the locale has a title')
    assert.ok(locale.meta.description, 'the locale has a description')
    assert.ok(locale.meta.detail, 'the locale points at its detail page')
  }
})

test('the screenshot manifest points at real images', () => {
  const screenshots = JSON.parse(readFileSync(resolve(root, 'screenshots.json'), 'utf8'))
  assert.ok(Array.isArray(screenshots) && screenshots.length > 0)
  for (const file of screenshots) {
    assert.ok(existsSync(resolve(root, file)), `${file} is missing`)
  }
})

test('the host half has no runtime dependency on the harness', (t) => {
  const bundle = resolve(root, 'lib', 'index.js')
  if (!existsSync(bundle)) {
    t.skip('the bundle is not built yet — run npm run build')
    return
  }

  const source = readFileSync(bundle, 'utf8')
  assert.doesNotMatch(
    source,
    /from\s*['"]@deepseek-ai\//,
    'the host half must not import the harness at runtime',
  )
  assert.match(source, /dsh-agent-brain/, 'the bundle carries the plugin name')
})

test('the client half registers itself under the package name', (t) => {
  const bundle = resolve(root, 'client', 'client.js')
  if (!existsSync(bundle)) {
    t.skip('the bundle is not built yet — run npm run build')
    return
  }

  const source = readFileSync(bundle, 'utf8')
  assert.match(source, /dsh-agent-brain/, 'the client bundle carries the plugin name')
  assert.match(
    source,
    /\/api\/dsh-agent-brain/,
    'the client talks to the same API prefix as the host',
  )
})
