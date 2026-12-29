import { build } from 'vite'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { forbiddenContent, testConfig } from './vite.config.js'
import { APP, ORIGIN, identity } from './environment.js'
import { deepStrictEqual, ok } from 'node:assert'

const frontend = fileURLToPath(new URL('../', import.meta.url))
const repository = fileURLToPath(new URL('../../', import.meta.url))
const dist = join(frontend, 'dist-test')
const publicDir = join(frontend, 'test-app/public')
const publicNames = ['covex-test.svg', 'manifest.webmanifest', 'preview.html', 'robots.txt']
const staticNames = new Set([...publicNames, 'index.html', 'release.json'])
const assetName = /^assets\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*-[a-zA-Z0-9_-]{8,}\.(?:css|js|mjs|svg|png|jpg|jpeg|webp|avif|woff|woff2)$/
const args = process.argv.slice(2)
const rehearsal = args.length === 2 && args[0] === '--mode' && args[1] === 'rehearsal'
ok(!args.length || rehearsal, 'Use npm run build:test-site [-- --mode rehearsal]')
const mode = rehearsal ? 'rehearsal' : 'release'
const git = (...command) => execFileSync('git', ['--no-optional-locks', ...command], {
  cwd: repository, encoding: 'utf8',
}).trim()

function assertSource() {
  const head = git('rev-parse', '--verify', 'HEAD')
  const revision = process.env.COVEX_COMMIT_SHA ?? (rehearsal ? head : null)
  ok(revision === head, 'Set COVEX_COMMIT_SHA to the full checked out revision')
  if (!rehearsal) ok(!git('status', '--porcelain', '--untracked-files=normal'), 'Release requires a clean checkout')
  return revision
}

const settings = { VITE_SITE_ORIGIN: ORIGIN, VITE_API_BASE: '/api', COVEX_DEPLOY_TARGET: 'test' }
for (const name of Object.keys(process.env)) {
  if (name.startsWith('VITE_') || name === 'COVEX_DEPLOY_TARGET') {
    ok(settings[name] === process.env[name], 'Unexpected build setting ' + name)
  }
}
ok(!process.env.NODE_ENV || process.env.NODE_ENV === 'production', 'Use production Vite compilation for both modes')
const revision = assertSource()
const release = identity(revision)

function regular(file) {
  const info = lstatSync(file)
  ok(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 16 * 1024 ** 2, 'Unexpected test asset')
  return readFileSync(file)
}

function validate(files) {
  for (const name of staticNames) ok(files.has(name), 'Missing test asset ' + name)
  for (const [name, content] of files) {
    ok(staticNames.has(name) || assetName.test(name), 'Unknown test asset ' + name)
    if (/\.(?:m?js|html|json|webmanifest|css|svg)$/.test(name)) {
      ok(!forbiddenContent(content.toString()), 'Production or restricted content in ' + name)
    }
  }
  deepStrictEqual(JSON.parse(files.get('manifest.webmanifest')), APP)
  deepStrictEqual(JSON.parse(files.get('release.json')), release)
  ok(files.get('index.html').includes('name="covex-build" content="' + mode + '"'), 'Missing test build marker')
}

// Avoid emptyOutDir on an operator path. Replace only a recognizable previous
// test output, leaving the last good build intact on validation or write errors.
function previousBuild() {
  const info = lstatSync(dist, { throwIfNoEntry: false })
  if (!info) return false
  ok(info.isDirectory(), 'dist-test must be a dedicated directory')
  const entries = readdirSync(dist)
  if (!entries.length) return true
  for (const name of entries) {
    const path = join(dist, name)
    if (name === 'assets') {
      ok(lstatSync(path).isDirectory(), 'Unexpected asset directory')
      for (const asset of readdirSync(path)) {
        ok(assetName.test('assets/' + asset), 'Unknown previous asset')
        regular(join(path, asset))
      }
    } else {
      ok(staticNames.has(name), 'Unrecognized existing test output')
      regular(path)
    }
  }
  const metadata = JSON.parse(regular(join(dist, 'release.json')))
  deepStrictEqual(metadata, identity(metadata.revision))
  return true
}

ok(lstatSync(publicDir).isDirectory(), 'Dedicated public directory required')
deepStrictEqual(readdirSync(publicDir).sort(), publicNames)
const files = new Map(publicNames.map(name => [name, regular(join(publicDir, name))]))
const result = await build(testConfig(revision, mode))
for (const asset of result.output) {
  ok(!files.has(asset.fileName), 'Duplicate test asset')
  files.set(asset.fileName, Buffer.from(asset.type === 'chunk' ? asset.code : asset.source))
}
validate(files)
ok(assertSource() === revision, 'Checkout changed while building')
const replace = previousBuild()
const stage = mkdtempSync(join(frontend, '.covex-test-'))
const old = join(stage, 'previous')
const fresh = join(stage, 'new')
let preserve = false
try {
  mkdirSync(join(fresh, 'assets'), { recursive: true })
  for (const [name, data] of files) writeFileSync(join(fresh, name), data, { flag: 'wx' })
  if (replace) renameSync(dist, old)
  try {
    renameSync(fresh, dist)
  } catch (error) {
    if (replace) {
      preserve = true
      renameSync(old, dist)
      preserve = false
    }
    throw error
  }
} finally {
  if (!preserve) rmSync(stage, { recursive: true })
}
const bytes = Array.from(files.values()).reduce((size, data) => size + data.length, 0)
console.log(JSON.stringify({ revision, mode, files: files.size, bytes, output: 'dist-test' }))
