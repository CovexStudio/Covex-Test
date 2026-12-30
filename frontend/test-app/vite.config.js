import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { relative } from 'node:path'
import { identity } from './environment.js'

const frontend = fileURLToPath(new URL('../', import.meta.url))
const app = fileURLToPath(new URL('.', import.meta.url))

// All dependencies outside the dedicated entry point need explicit review.
// Inspect the graph before tree shaking as well as the bytes actually emitted.
const shared = new Set([
  'public/covex-chevron.svg',
  'public/fonts/inter-400-900-latin.woff2',
  'public/fonts/jetbrains-mono-400-700-latin.woff2',
  'src/generated/covenant-atlas.json',
  'src/lib/spendJson.js', 'src/lib/kaspaScript.js', 'src/lib/opcodePolicy.js',
  'src/lib/opcodeScript.js', 'src/lib/rawInstruction.js', 'src/lib/editableSource.js',
  'src/lib/vprogModel.js', 'src/lib/vprogProject.js', 'src/lib/vprogVectors.json',
  'src/lib/treasuryExample.js', 'src/lib/platform/codec.js',
])

export function allowedModule(id) {
  if (/^\0?(?:vite|rolldown)\//.test(id)) return true
  const path = relative(frontend, id.replace(/^\0/, '').split('?')[0]).replaceAll('\\', '/')
  if (/^test-app\/lab\/offline\//i.test(path) || /\/(?:check-[^/]+|build)\.mjs$|\.(?:spec|test)\.[jt]sx?$/.test(path)) return false
  if (/^test-app\/(?!public\/)[\w./-]+\.(?:jsx?|mjs|css|json|html|svg)$/.test(path)) return true
  return shared.has(path) || /^node_modules\/(?:react|react-dom|scheduler|acorn|@noble\/hashes|@lezer\/(?:html|lr|common|highlight))\//.test(path)
}

export function forbiddenContent(text) {
  if (text.includes('covex.offline.inventory.v1')) return true
  // The separate, approved test wallet origin is the only permitted literal.
  // Never strip a subdomain, another port, a URL suffix, or an unquoted name.
  const content = text.replace(/(^|[\s=(:,;{[])(["'`])https:\/\/test-wallet\.covex\.studio\2(?=$|[\s,;:)\]}])/g, '$1')
  return /(?:api|wallet|staging)\.covex\.studio|wss?:\/\/|sourceMappingURL\s*=|\/api\/(?:broadcast|tier-intents|paid-status|profile|platform)|serviceWorker\.register|covex:studio-vprog:|-----BEGIN [^-\r\n]*PRIVATE KEY-----/i.test(content)
}

export function testConfig(revision, mode) {
  const profile = identity(revision)
  if (mode !== 'release' && mode !== 'rehearsal') throw new Error('Unsupported test build mode')
  return defineConfig({
    root: app,
    mode,
    configFile: false,
    envDir: false,
    envPrefix: [],
    // Explicit allowlisted files are copied only after the bundle is checked.
    publicDir: fileURLToPath(new URL('./public/', import.meta.url)),
    define: { 'import.meta.env.COVEX_TEST_REVISION': JSON.stringify(revision) },
    plugins: [
      react(),
      {
        name: 'covex-test-boundary',
        transformIndexHtml() {
          return [{ tag: 'meta', attrs: { name: 'covex-build', content: mode }, injectTo: 'head' }]
        },
        generateBundle() {
          for (const id of this.getModuleIds()) {
            if (!allowedModule(id)) this.error('Unreviewed test dependency ' + id)
          }
          this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify(profile) + '\n' })
        },
      },
    ],
    build: {
      outDir: '../dist-test',
      write: false,
      copyPublicDir: false,
      emptyOutDir: false,
      sourcemap: false,
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
    },
  })
}

// Invoking the CLI with arbitrary Vite flags would bypass ownership and revision checks.
export default defineConfig(() => { throw new Error('Use npm run build:test-site') })
