import { inspectScript, SCRIPT_SAMPLE } from './script.js'
import { inspectAssets, ASSET_SAMPLE, receiveSample } from './assets.js'
import { inspectJournal, inspectReplay, modelSample, sampleJournal } from './history.js'
import { inspectObservation, networkSample, observationLimit, wireSample } from './observations.js'
import { testRelease } from './releaseRules.js'

// A selected test environment is review context only. A journal contains
// no network identity and a model replay cannot supply one.
function programReview(report, network) {
  const release = testRelease(network)
  const model = report.method === 'offline-model-replay'
  const method = model ? 'local-credit-model' : 'record-inspection'
  const scope = model ? 'Local credit model' : 'Local record inspection'
  return {
    ...report,
    facts: { ...report.facts, 'Review scope': scope, 'Network identity': 'Unverified' },
    references: { ...report.references, ...(release ? { release } : {}),
      vprog: { method, networkAuthenticated: false, deploymentVerified: false } },
  }
}

export const tools = [
  {
    key: 'script', nav: 'Script', title: 'Inspect script bytes', action: 'Decode script',
    intro: 'Decode a script to distinguish opcodes from data and compare the rules for Testnet 10 and Testnet 14.',
    main: 'Script hex', hint: 'Use up to 10,000 bytes. Spaces and line breaks are fine.',
    other: 'Native comparison', optional: true, rows: 4,
    help: 'Import the paired Testnet 14 JSON report to compare recorded costs and verdicts.',
    samples: [['Script example', () => [SCRIPT_SAMPLE]], ['Flag example', () => ['51 e0 75 51']]], inspect: inspectScript,
    context: 'Reading the script',
    detail: 'The decoder steps over each data push before reading the next instruction. You can inspect historical instructions without running them.',
    limit: 'Native execution requires a separate Testnet 14 engine. A comparison must use identical script bytes, engine revision, budget and cost settings.',
  },
  {
    key: 'assets', nav: 'Assets', title: 'Review KCC-20 state', action: 'Check state',
    intro: 'Read token units and ownership rules, or compare the inputs and outputs of a proposed transfer.',
    main: 'State hex or transfer JSON', hint: 'Use a 112-byte state or a version 1 transfer review.',
    samples: [['State example', () => [ASSET_SAMPLE]], ['Transfer example', () => [receiveSample()]]],
    inspect: inspectAssets, context: 'Checking the amounts',
    detail: 'A transfer review compares exact base units and the extension commitment across one covenant family. This reference supports up to three inputs and three outputs.',
    limit: 'For a threshold receive, the first output must preserve the owner and borrowing rule, keep the coin value and increase the token amount by more than the threshold.',
  },
  {
    key: 'journal', nav: 'Journal', title: 'Read a vProg journal', action: 'Read journal',
    intro: 'Inspect the state, program and lane recorded in one public transition.',
    main: 'Journal hex', hint: 'Use a 352-byte record or the earlier 320-byte format.',
    other: 'Sequence or reference', optional: true, rows: 3,
    help: 'Use an independently checked 32-byte sequence commitment or a journal reference in JSON.',
    samples: [['Current format', () => [sampleJournal()]], ['Earlier format', () => [sampleJournal(0, 320)]]],
    inspect: (raw, reference, context) => programReview(inspectJournal(raw, reference), context?.network), context: 'Two wire formats',
    detail: 'The 352-byte journal adds a deposit script hash before its final field, the lane key. The 320-byte journal has no deposit field.',
    limit: 'A field comparison checks equality only. Authenticate the block and its history separately.',
  },
  {
    key: 'replay', nav: 'Replay', title: 'Replay ordered history', action: 'Review history',
    intro: 'Check links between vProg journals or replay an exported model with fictional credits.',
    main: 'Journal lines or model JSON', hint: 'Enter 2 to 64 journals, one per line, or open a version 1 offline project.',
    other: 'Final sequence or reference', optional: true, rows: 3,
    help: 'For journals only. Supply a 32-byte final commitment or independent reference JSON to check the program, lane and endpoints.',
    samples: [['Journal example', () => [[sampleJournal(), sampleJournal(1)].join('\n')]],
      ['Model example', () => [modelSample()]]],
    inspect: (raw, reference, context) => programReview(inspectReplay(raw, reference), context?.network), context: 'Two ways to check history',
    detail: 'Journal review compares the state and lane between each pair of records. A model replay rebuilds the local program and checks the ordered actions against its checkpoint.',
    limit: 'Neither path runs an upstream guest, verifies a proof or establishes payment. A missing interval needs its original records.',
  },
  {
    key: 'observations', nav: 'Network', title: 'Check a network report', action: 'Check report',
    maxBytes: observationLimit, otherMaxBytes: observationLimit,
    intro: 'Compare a recent node observation with a reviewed reference, or inspect a saved wire summary.',
    main: 'Observation or wire summary JSON', hint: 'Use a node-read capture from the past 60 seconds or output from the local Python reader.',
    other: 'Reviewed reference JSON', rows: 5, help: 'Required for a node-read capture. Leave blank for a wire summary. Each file can be up to 8 KiB.',
    samples: [['Disconnected example', networkSample], ['Wire example', wireSample]], inspect: inspectObservation,
    context: 'Checking the target',
    detail: 'The comparison checks the full network ID, instance, endpoint identity, reset epoch, genesis, node build and rule set. Both records must identify this release.',
    limit: 'Local review does not connect to a node. Select the corresponding test network to also compare its current service epoch when available.',
  },
]

const standalone = new Set(['script', 'journal', 'replay', 'assets'])
export function reviewChanged(report, { network, revision, epoch, scope, tool }) {
  if (report.network !== network || report.revision !== revision) return true
  // The local editor has one immutable epoch. Initial diagnostics and the
  // status timeout only change its visibility, not the input or engine.
  if (network === 'local' && standalone.has(tool)) {
    return [epoch, report.profileEpoch].some(value => value !== null && value !== 1)
  }
  return report.profileEpoch !== epoch || report.scope !== scope
}

export function summaryFile(report, includeIds, includeFacts) {
  const { checkedAt, revision, network, profileEpoch, sample, method, title, description, identifiers, facts, references } = report
  return JSON.stringify({
    schema: 'covex.test.lab-summary.v1', method, checkedAt, revision, selectedProfile: network, profileEpoch,
    source: report.source ?? 'hosted-test-build',
    input: sample ? 'example' : 'user-supplied', title, description, references,
    status: 'local-review-complete', nativeExecuted: false, guestExecutionVerified: false,
    ...(includeFacts ? { facts } : {}), ...(includeIds ? { identifiers } : {}),
    liveVerified: false, proofVerified: false, actionAuthorized: false, transactionAccepted: false,
    settled: false, paymentVerified: false,
  }, null, 2)
}
