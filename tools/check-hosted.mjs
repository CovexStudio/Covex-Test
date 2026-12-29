// Run the entire hosted suite, then compare its actual case names and outcomes.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyCoverage } from './hosted-coverage.mjs'

const root = fileURLToPath(new URL('../frontend/', import.meta.url))
const expected = JSON.parse(readFileSync(new URL('./hosted-tests.json', import.meta.url), 'utf8'))
const work = mkdtempSync(join(tmpdir(), 'covex-test-check-'))
try {
  const output = join(work, 'result.json')
  execFileSync(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=1',
    '--reporter=default', '--reporter=json', '--outputFile.json=' + output], { cwd: root, stdio: 'inherit' })
  const results = verifyCoverage(JSON.parse(readFileSync(output, 'utf8')), expected, root)
  console.log(JSON.stringify(results))
} finally {
  rmSync(work, { recursive: true, force: true })
}
