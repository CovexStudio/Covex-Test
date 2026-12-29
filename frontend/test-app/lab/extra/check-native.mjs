// Run from frontend with a reviewed standalone binary. No visitor input,
// transaction, node, key or browser is used. See README.md for the command.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { revision, vectors } from './check-vectors.mjs'

const file = process.argv[2]
assert.ok(file && isAbsolute(file) && process.argv.length <= 4, 'Pass the absolute path to the reviewed TN14 binary and optional expected file SHA-256.')
const executable = realpathSync(file)
const digest = createHash('sha256').update(readFileSync(executable)).digest('hex')
if (process.argv[3] !== undefined) assert.equal(digest, process.argv[3], 'Executable differs from the reviewed build')
const run = (hex, budget, sha) => spawnSync(executable,
  ['--budget', String(budget), '--expect-sha256', sha], {
    input: hex, encoding: 'utf8', env: { LANG: 'C' }, timeout: 2500, shell: false, maxBuffer: 8192,
  })
console.log(JSON.stringify({ revision, executableSha256: digest }))
for (const vector of vectors) {
  const { hex, budget, scriptSha256, paired } = vector
  const result = run(hex, budget, scriptSha256)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  const imported = JSON.parse(result.stdout)
  assert.deepEqual(imported, paired, 'Unexpected native result for ' + hex + ' at budget ' + budget)
  console.log(JSON.stringify({ hex, paired: imported }))
}

const [zero, one] = vectors
const refuse = (report, reason) => {
  assert.equal(report.status, 2)
  assert.equal(report.stdout, '')
  assert.match(report.stderr, reason)
}
refuse(run(one.hex, one.budget, zero.scriptSha256), /digest mismatch/i)
refuse(run('02ff', one.budget, zero.scriptSha256), /incomplete direct data push/i)
refuse(run('8b', one.budget, zero.scriptSha256), /outside the standalone/i)
refuse(run(one.hex, 0, one.scriptSha256), /budget/i)
refuse(run(one.hex, 1000001, one.scriptSha256), /budget/i)
console.log(JSON.stringify({ pairedCases: vectors.length, isolatedRuns: vectors.length * 2, refusedInputs: 5 }))
