import { NETWORKS, ORIGIN } from '../environment.js'
import { check, documentOf, identifier, shape, textWithinLimit, uint64 } from './records.js'
import { ENGINE } from './script.js'

const tags = ['instanceId', 'genesis', 'endpointId', 'nodeBuild', 'rulesId']
const nodeKeys = ['network', 'epoch', ...tags]
const base = ['schema', 'origin', 'revision', 'operation', 'wallet', 'program']
export const observationLimit = 8192

function input(raw) {
  check(new TextEncoder().encode(textWithinLimit(raw)).length <= observationLimit,
    'Each network record must be 8 KiB or smaller.')
  return documentOf(raw)
}

function wireReview(item, expected, network) {
  check(!expected.trim(), 'A wire summary cannot establish identity. Clear the reviewed reference for file inspection.')
  shape(item, ['schema', 'source', 'schemaRevision', 'network', 'requestId', 'rpcApiVersion',
    'rpcApiRevision', 'serverVersion', 'hasUtxoIndex', 'reportedSynced', 'virtualDaaScore',
    'providerConnected', 'actionAuthorized', 'liveVerified'], 'the wire summary')
  check(item.schemaRevision === ENGINE && item.source === 'provided-get-server-info' &&
    item.providerConnected === false && item.actionAuthorized === false && item.liveVerified === false,
  'Use a read-only summary from the pinned wire reader.')
  check(['testnet-10', 'testnet-14', 'simnet'].includes(item.network) &&
    (network === 'local' || network === item.network), 'Check the exact target of the wire summary.')
  const u32 = n => Number.isInteger(n) && n >= 0 && !Object.is(n, -0) && n <= 0xffffffff
  check(u32(item.rpcApiVersion) && item.rpcApiVersion && u32(item.rpcApiRevision) &&
    typeof item.serverVersion === 'string' && /^[0-9][0-9A-Za-z.+_-]{0,62}$/.test(item.serverVersion) &&
    typeof item.hasUtxoIndex === 'boolean' && typeof item.reportedSynced === 'boolean',
  'Check the reported server version, API and status fields.')
  check(uint64(item.requestId, 'Request ID') > 0n, 'Use a positive request ID.')
  uint64(item.virtualDaaScore, 'DAA score')
  return {
    method: 'wire-summary', title: 'Reported node settings',
    description: 'This summary describes a supplied reply. Its origin, freshness and active rules remain unverified.',
    facts: { 'Reported target': NETWORKS[item.network], 'Server version': item.serverVersion,
      'RPC version': item.rpcApiVersion + '.' + item.rpcApiRevision,
      'Virtual DAA score': item.virtualDaaScore, 'UTXO index': item.hasUtxoIndex ? 'Reported' : 'Not reported',
      'Reported sync': item.reportedSynced ? 'Synced' : 'Incomplete', 'Capture freshness': 'Unknown' },
    identifiers: { 'Request ID': item.requestId },
    references: { schema: item.schema, encoder: ENGINE, target: item.network },
    wireCommand: 'python3 -IB scripts/covex_lab.py inspect-wire --target ' + item.network +
      ' --id ' + item.requestId + ' < response.bin',
  }
}

// Browser comparison of the node-read subset of the independently reviewed
// operator format. No URL, RPC method or wallet material is accepted here.
export function inspectObservation(raw, expected, { network, environment, now }) {
  const capture = input(raw)
  if (capture?.schema === 'covex.test.node-wire.v1') return wireReview(capture, expected, network)
  check(expected.trim(), 'Provide the reviewed reference for this observation.')
  const review = input(expected)
  shape(review, [...base, ...nodeKeys, 'reviewedAt', 'validUntil'], 'the reviewed reference')
  shape(capture, [...base, 'observedAt', 'node'], 'the captured observation')
  check(review.schema === 'covex-test-review-v1' && capture.schema === 'covex-test-observation-v1',
    'Use a version 1 reference and observation.')
  shape(capture.node, [...nodeKeys, 'connected', 'synced', 'operationChecked'], 'the node observation')
  for (const record of [review, capture]) {
    check(record.origin === ORIGIN && record.operation === 'node-read' && record.wallet === null && record.program === null,
      'Use a public Covex Test node-read record without wallet or program data.')
    check(record.revision === environment.revision && /^[a-f0-9]{40}$/.test(record.revision) && !/^0+$/.test(record.revision),
      'The record describes another release. Compare it with the original build.')
  }
  const target = review.network
  check(['testnet-10', 'testnet-14', 'simnet'].includes(target), 'The full test network ID is required.')
  check(network === 'local' || network === target, 'Select the original network to compare this record.')
  check(Number.isSafeInteger(review.epoch) && review.epoch > 0 && review.epoch <= 2147483647,
    'The reset epoch is invalid.')
  for (const tag of tags) {
    check(identifier(review[tag]) && !/^0+$/.test(review[tag]), 'The reference is missing a public identity tag.')
  }
  for (const key of nodeKeys) {
    check(capture.node[key] === review[key], 'The node and reference disagree on ' + key + '.')
  }
  for (const key of ['connected', 'synced', 'operationChecked']) {
    check(typeof capture.node[key] === 'boolean', 'Node status values must be true or false.')
  }
  check([review.reviewedAt, review.validUntil, capture.observedAt, now]
    .every(t => Number.isSafeInteger(t) && t > 0) && review.reviewedAt <= capture.observedAt &&
    capture.observedAt <= now && now < review.validUntil, 'The record falls outside its review window.')
  check(now - capture.observedAt <= 60, 'This observation is older than 60 seconds. Obtain a fresh capture.')
  const profile = network === target && environment.service === 'ready'
    ? environment.status?.profiles?.find(entry => entry.id === network) : null
  if (network === target) {
    check(environment.service !== 'suspended', 'The service is suspended. Use local simulation to compare public records only.')
    check(environment.service !== 'ready' || profile, 'The selected service profile is missing.')
  }
  if (profile) {
    check(profile.epoch === review.epoch, 'This record belongs to an earlier or unrecognized network instance.')
    check(profile.status === 'setup-required' && profile.reset !== 'pending',
      'The service is suspended or a reset is pending. Keep the report for historical review.')
  }
  const reported = capture.node.connected && capture.node.synced && capture.node.operationChecked
  const facts = {
    'Reported target': NETWORKS[target], 'Reset epoch': String(review.epoch),
    'Service reference': profile ? 'Epoch matches' : 'Not compared',
    'Capture age at review': (now - capture.observedAt) + ' s',
    'Reported connection': capture.node.connected ? 'Connected' : 'Disconnected',
    'Reported sync': capture.node.synced ? 'Synced' : 'Incomplete',
    'Read checked': capture.node.operationChecked ? 'Reported' : 'Missing',
  }
  return {
    method: 'node-record-comparison', title: reported ? 'Public record fields match' : 'Connection unconfirmed',
    description: 'This compares two supplied records. No service authenticated the capture. The viewer stays disconnected.',
    facts, references: { review: review.schema, capture: capture.schema, target, observedEpoch: review.epoch },
    identifiers: {
      'Reported genesis': review.genesis, 'Instance ID': review.instanceId, 'Endpoint identity': review.endpointId,
      'Node build': review.nodeBuild, 'Active rules reference': review.rulesId,
    },
  }
}

export function networkSample({ network, environment, now }) {
  const target = network === 'local' ? 'testnet-10' : network
  const epoch = environment.status?.profiles?.find(item => item.id === target)?.epoch || 1
  const fields = { network: target, epoch, instanceId: '1'.repeat(64), genesis: '2'.repeat(64),
    endpointId: '3'.repeat(64), nodeBuild: '4'.repeat(64), rulesId: '5'.repeat(64) }
  const common = { origin: ORIGIN, revision: environment.revision, operation: 'node-read', wallet: null, program: null }
  const reference = { schema: 'covex-test-review-v1', ...common, ...fields, reviewedAt: now - 60, validUntil: now + 300 }
  const observation = { schema: 'covex-test-observation-v1', ...common, observedAt: now,
    node: { ...fields, connected: false, synced: false, operationChecked: false } }
  return [JSON.stringify(observation, null, 2), JSON.stringify(reference, null, 2)]
}

export function wireSample({ network }) {
  return [JSON.stringify({
    schema: 'covex.test.node-wire.v1', source: 'provided-get-server-info', schemaRevision: ENGINE,
    network: network === 'local' ? 'testnet-14' : network, requestId: '71', rpcApiVersion: 1,
    rpcApiRevision: 2, serverVersion: '2.3.0-tn14.1', hasUtxoIndex: true, reportedSynced: false,
    virtualDaaScore: '9007199254740993', providerConnected: false, actionAuthorized: false, liveVerified: false,
  }, null, 2)]
}
