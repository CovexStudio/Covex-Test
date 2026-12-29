import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyCoverage } from './hosted-coverage.mjs'

const required = { 'test-app/lab/Lab.test.jsx': ['reads program', 'rejects stale inputs'] }
const report = () => ({
  success: true, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, numFailedTestSuites: 0,
  numPendingTestSuites: 0, numPassedTests: 2, numTotalTests: 2, testResults: [{
    name: '/root/test-app/lab/Lab.test.jsx', status: 'passed',
    assertionResults: Object.values(required)[0].map(fullName => ({ fullName, status: 'passed' })),
  }],
})
const inspect = result => verifyCoverage(result, required, '/root')

test('a same-count substitution cannot conceal a missing named test', () => {
  assert.deepEqual(inspect(report()), { suites: 1, passed: 2, required: 2, additional: 0 })
  const changed = report()
  changed.testResults[0].assertionResults[1].fullName = 'reads another program'
  assert.throws(() => inspect(changed), /Required test missing/)
})

test('incomplete reports, skipped checks and repeated names all fail', () => {
  for (const edit of [
    result => { result.numPassedTests-- },
    result => { result.numTodoTests = 1 },
    result => { result.testResults = [] },
    result => { result.testResults[0].assertionResults[1].fullName = 'reads program' },
    result => { result.testResults[0].assertionResults[0].status = 'skipped' },
  ]) {
    const broken = report()
    edit(broken)
    assert.throws(() => inspect(broken))
  }
})
