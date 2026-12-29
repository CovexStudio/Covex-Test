// Public, test-profile file inspection. Nothing in this module creates a
// provider, transaction input, wallet request or reusable balance.
import { sha256Hex } from '../../../src/lib/platform/codec.js'
import { NETWORKS } from '../../environment.js'
import { evaluateOperation } from '../../eligibility.js'
import { inspectObservation, networkSample, observationLimit } from '../observations.js'
import { check, documentOf, identifier, shape, textWithinLimit, uint64 } from '../records.js'

const reportSchema = 'covex.test.outputs.v1'
const reviewSchema = 'covex.test.outputs-review.v1'
const reportLimit = 256 * 1024
const publicId = id => identifier(id) && !/^0+$/.test(id)
const digest = text => sha256Hex(new TextEncoder().encode(text))
const query = ['blockId', 'covenantId', 'virtualDaaScore']

function readRows(report) {
  check(Array.isArray(report.outputs) && report.outputs.length <= 500, 'Include up to 500 outputs from one covenant.')
  const tip = uint64(report.virtualDaaScore, 'Virtual DAA score')
  const seen = new Set()
  const scores = new Map()
  let total = 0n
  const rows = report.outputs.map((entry, i) => {
    const row = 'output ' + (i + 1)
    shape(entry, ['transactionId', 'index', 'covenantId', 'amountSompi', 'blockDaaScore'], row)
    check(entry.covenantId === report.covenantId, 'Check the covenant ID for ' + row + '.')
    const { transactionId, index, blockDaaScore, amountSompi } = entry
    check(publicId(transactionId) && Number.isInteger(index) && index >= 0 && !Object.is(index, -0) &&
      index <= 0xffffffff, 'Check the transaction ID and index for ' + row + '.')
    const outpoint = transactionId + ':' + index
    check(!seen.has(outpoint), 'The file lists the same output more than once.')
    seen.add(outpoint)
    check(uint64(blockDaaScore, 'Block DAA score') <= tip &&
      (!scores.has(transactionId) || scores.get(transactionId) === blockDaaScore),
    'The block score conflicts with another entry or falls after the observation.')
    scores.set(transactionId, blockDaaScore)
    const amount = uint64(amountSompi, 'Amount for ' + row)
    check(amount > 0n, 'Enter a positive amount in sompi for ' + row + '.')
    total += amount
    return [outpoint, amountSompi]
  })
  return { rows, total }
}

function serviceProfile({ environment, network, now }) {
  // Use only the host's own status and expiry policy. The imported files
  // cannot supply capabilities or upgrade the service's reported state.
  const status = evaluateOperation({ network, environment, operation: 'node-read', now })
  if (status.code === 'service-offline' || status.code === 'stale-service') return null
  check(!status.allowed && ['setup-required', 'reset-pending', 'suspended'].includes(status.code),
    'Check the test service identity before comparing records.')
  return status
}

function historicalReason(profile, review, observation, now) {
  if (!profile) return 'The service epoch is unavailable.'
  check(profile.epoch >= review.epoch, 'This file reports a later reset epoch. Check the service and original network.')
  if (profile.epoch > review.epoch) return 'The test network has reset since this capture.'
  if (profile.code === 'reset-pending') return 'A reset is pending on this network.'
  if (profile.code === 'suspended') return 'The service is suspended.'
  if (now >= review.validUntil || now - observation.observedAt > 60) return 'The observation or its review has expired.'
  const { connected, synced, operationChecked } = observation.node
  if (!(connected && synced && operationChecked)) return 'The capture lacks a confirmed read from a synced node.'
  return ''
}

export function inspectTestOutputs(raw, expected, context) {
  const { network, environment, now } = context
  const report = documentOf(textWithinLimit(raw, reportLimit))
  const reference = documentOf(textWithinLimit(expected, observationLimit))
  shape(report, ['schema', 'observation', ...query, 'outputs'], 'the test output report')
  shape(reference, ['schema', 'review', ...query, 'reportSha256'], 'the output reference')
  check(report.schema === reportSchema && reference.schema === reviewSchema, 'Use version 1 test output files.')
  check(reference.reportSha256 === digest(raw),
    'The file bytes differ from the reviewed digest. Open the original report without reformatting it.')
  check(publicId(report.covenantId) && publicId(report.blockId) && query.every(key => report[key] === reference[key]),
    'The two files must identify the same covenant, block and DAA score.')

  const { observation } = report
  const { review } = reference
  const target = review?.network
  const observedAt = observation?.observedAt
  check(Number.isSafeInteger(now) && Number.isSafeInteger(observedAt) && observedAt > 0 && observedAt <= now,
    'The observation time is missing or in the future.')
  const sample = testOutputSample({ ...context, now: observedAt })
  const example = raw === sample[0] && expected === sample[1]
  check((example && network === 'local') || (network === target && ['testnet-10', 'testnet-14', 'simnet'].includes(target)),
    'Select the original test network before reviewing your files. Local simulation accepts the example only.')

  // Historical records must still have a valid public identity and review at
  // capture time. Revalidate at the actual current time for every current file.
  const captureJson = JSON.stringify(observation)
  const reviewJson = JSON.stringify(review)
  const atCapture = inspectObservation(captureJson, reviewJson, {
    network: target, now: observedAt, environment: { revision: environment.revision, service: 'offline' },
  })
  const { rows, total } = readRows(report)
  const profile = example ? null : serviceProfile(context)
  const reason = example ? '' : historicalReason(profile, review, observation, now)
  if (!example && !reason) inspectObservation(captureJson, reviewJson, context)
  const classification = example ? 'example' : reason ? 'historical' : 'file-only'
  const facts = {
    'Reported target': NETWORKS[target], 'Reset epoch': String(review.epoch),
    'Service epoch': example ? 'Example only' : profile ? String(profile.epoch) : 'Unknown',
    'Instance check': 'Unverified',
    'Virtual DAA score': report.virtualDaaScore,
  }
  const common = {
    method: 'inventory-test-outputs',
    references: { schema: reportSchema, review: reviewSchema, classification,
      target, observedEpoch: review.epoch, observedAt },
    identifiers: { ...atCapture.identifiers, 'Covenant ID': report.covenantId, 'Block ID': report.blockId,
      'File SHA-256': reference.reportSha256 },
  }
  if (reason) return {
    ...common, title: 'Historical record only', facts,
    description: reason + ' Keep the original file for reference. Outputs and totals are unavailable.',
  }
  return {
    ...common, title: 'Recorded test outputs',
    description: example ? 'This disconnected example uses fictional amounts. No node was contacted.'
      : 'The public files agree. Their source and the status of each output remain unverified. These amounts describe the file only.',
    facts: { ...facts, 'Output rows': String(rows.length), 'Recorded sompi': rows.length ? String(total) : 'No rows supplied' },
    table: { headers: ['Outpoint', 'Sompi'], rows },
  }
}

export function testOutputSample(context) {
  const [capture, subject] = networkSample(context)
  const covenantId = 'c'.repeat(64)
  const scope = { covenantId, blockId: 'b'.repeat(64), virtualDaaScore: '63548097' }
  const outputs = ['9007199254740993', '100000001'].map((amountSompi, index) => ({
    transactionId: '8'.repeat(64), index, covenantId, amountSompi, blockDaaScore: '63548092',
  }))
  const raw = JSON.stringify({ schema: reportSchema, observation: JSON.parse(capture), ...scope, outputs }, null, 2)
  const reference = { schema: reviewSchema, review: JSON.parse(subject), ...scope, reportSha256: digest(raw) }
  return [raw, JSON.stringify(reference, null, 2)]
}

export const testOutputTool = {
  key: 'outputs', nav: 'Outputs', title: 'Review test outputs', action: 'Review outputs',
  intro: 'Compare one covenant’s recorded outputs with a separate public reference for the same test network.',
  main: 'Output report JSON', hint: 'Select the original test network for your files. Local simulation uses a disconnected example.',
  other: 'Output reference JSON', rows: 5, maxBytes: reportLimit, otherMaxBytes: observationLimit,
  help: 'Use an independently reviewed reference for the exact report bytes, network instance, covenant and block.',
  samples: [['Output example', testOutputSample]], inspect: inspectTestOutputs,
  context: 'What the files show',
  detail: 'The Lab checks up to 500 outputs for duplicate references, conflicting block scores and incorrect units. It adds the recorded amounts in whole sompi.',
  limit: 'After a reset or an expired observation, only the original context is shown. A file cannot establish a balance or approve a transfer.',
}
