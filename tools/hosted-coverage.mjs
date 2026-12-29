import assert from 'node:assert/strict'
import { relative, sep } from 'node:path'

export function verifyCoverage(report, expected, root) {
  assert.equal(report.success, true, 'An upstream suite did not complete successfully')
  for (const key of ['numFailedTests', 'numPendingTests', 'numTodoTests', 'numFailedTestSuites', 'numPendingTestSuites']) {
    assert.equal(report[key], 0, 'Nonzero or missing ' + key)
  }
  assert.ok(Object.keys(expected).length > 0, 'No expected suites')
  const observed = new Map()
  let passed = 0
  let required = 0
  for (const file of report.testResults) {
    const name = relative(root, file.name).split(sep).join('/')
    assert.ok(name.startsWith('test-app/'), 'Test outside the hosted suite')
    assert.ok(!observed.has(name), 'Duplicate suite ' + name)
    assert.equal(file.status, 'passed', name)
    const cases = new Set()
    for (const row of file.assertionResults) {
      assert.equal(row.status, 'passed', name + ' ' + row.fullName)
      assert.ok(row.fullName && !cases.has(row.fullName), 'Missing or duplicate test name ' + name)
      cases.add(row.fullName)
      passed++
    }
    assert.ok(cases.size, 'Empty suite ' + name)
    observed.set(name, cases)
  }
  for (const [file, names] of Object.entries(expected)) {
    assert.ok(observed.has(file), 'Required suite missing ' + file)
    assert.ok(names.length && new Set(names).size === names.length, 'Invalid inventory ' + file)
    for (const name of names) {
      assert.ok(observed.get(file).has(name), 'Required test missing ' + file + ' ' + name)
      required++
    }
  }
  assert.equal(passed, report.numPassedTests)
  assert.equal(passed, report.numTotalTests)
  return { suites: observed.size, required, passed, additional: passed - required }
}
