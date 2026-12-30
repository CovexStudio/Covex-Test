import { useState } from 'react'
import { numberModelKind } from '../../rehearsal.js'
import { NETWORKS } from '../../environment.js'
import { searchInstructions, testRelease } from '../releaseRules.js'
import { ENGINE, supportedByHelper } from '../script.js'
import './rules.css'

const test10 = testRelease('testnet-10')
const test14 = testRelease('testnet-14')
const ruleText = {
  defined: 'Defined', stops: 'Fails if reached', invalid: 'Invalid', disabled: 'Disabled', illegal: 'Always illegal',
}
const modelText = { literal: 'Numeric push', operation: 'Numeric', constant: 'Constant' }
const pageSize = 12

function RulesTable({ items }) {
  const [offset, setOffset] = useState(0)
  const end = Math.min(items.length, offset + pageSize)
  if (!items.length) return <p className="lab-help" role="status">No match. Enter a two-digit hex byte or part of an opcode name.</p>
  return (
    <>
      <div className="lab-pages lab-rule-pages">
        <p role="status">{offset + 1}–{end} of {items.length} {items.length === 1 ? 'entry' : 'entries'}</p>
        {items.length > pageSize && <div>
          <button type="button" aria-disabled={!offset} onClick={() => {
            if (offset > 0) setOffset(offset - pageSize)
          }}>Previous</button>
          <button type="button" aria-disabled={end === items.length} onClick={() => {
            if (end < items.length) setOffset(offset + pageSize)
          }}>Next</button>
        </div>}
      </div>
      <table className="lab-table lab-rule-table" aria-label="Opcode support by release and local tool">
        <thead><tr>
          <th scope="col">Hex and name</th>
          <th scope="col">Testnet 10</th>
          <th scope="col">Testnet 14</th>
          <th scope="col">Browser model</th>
          <th scope="col">Standalone helper</th>
        </tr></thead>
        <tbody>
          {items.slice(offset, end).map(({ byte, hex, name, kind, extra }) => (
            <tr key={hex}>
              <th scope="row"><code>{hex}</code> {name}</th>
              <td data-field="Testnet 10">{extra ? 'Unassigned' : ruleText[kind]}</td>
              <td data-field="Testnet 14">{extra ? 'Enabled' : ruleText[kind]}</td>
              <td data-field="Browser model">{modelText[numberModelKind(byte)] || 'Inspect only'}</td>
              <td data-field="Standalone helper">{supportedByHelper(byte) ? 'Included' : 'Excluded'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

export function OpcodeGuide({ network }) {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('changes')
  const items = searchInstructions(query, group)
  const selected = testRelease(network)
  return (
    <details className="lab-disclosure lab-rules">
      <summary>Compare opcode rules</summary>
      <p>Testnet 10 ({test10.tag}) leaves nine bytes unassigned. Testnet 14 ({test14.tag}) enables those instructions by default.
        {selected ? ' You’re reviewing ' + NETWORKS[network] + '.' : ' Neither column describes this local environment.'}</p>
      <p className="lab-help">These are release settings. A node may use different rules. A defined opcode can still fail when a script runs.</p>
      <div className="lab-rule-query">
        <label>Opcode name or hex
          <input type="search" value={query} maxLength={70} onChange={event => setQuery(event.target.value)}
            spellCheck={false} autoComplete="off" placeholder="Search all 256 bytes" />
        </label>
        <label>Browse
          <select value={query.trim() ? 'all' : group} disabled={!!query.trim()} onChange={event => setGroup(event.target.value)}>
            <option value="changes">Differences only</option>
            <option value="all">All 256 bytes</option>
          </select>
        </label>
      </div>
      <RulesTable key={group + ':' + query} items={items} />
      <p className="lab-help">Build models small integers and selected operations. Covex preserves OpZkPrecompile for inspection only.
        The Testnet 14 helper ({ENGINE.slice(0, 8)}) runs separately with the extra instructions off and on. It accepts a limited set of bytes.</p>
    </details>
  )
}

export function ProgramGuide({ network }) {
  const selected = testRelease(network)
  return (
    <details className="lab-disclosure lab-rules">
      <summary>What a vProg record can show</summary>
      <p>A vProg journal describes a change in program state. At 352 bytes it includes a deposit script hash.
        The earlier format uses 320 bytes. Compare the program, lane and final commitment against an independent reference.</p>
      <p>{selected ? NETWORKS[network] + ' is the selected review profile. ' : ''}
        Neither format identifies the network. A matching record cannot prove a deployment or a payment.</p>
      <p>The local model replays fictional credits. No guest or proof runs here. Settlement requires a verified program,
        a matching funded output and an accepted transaction.</p>
    </details>
  )
}
