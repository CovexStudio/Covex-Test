import { useEffect, useRef, useState } from 'react'
import { MAX_INPUT, check, textWithinLimit } from './records.js'
import { comparisonProfileHint, supportsComparison } from './script.js'
import { reviewChanged, summaryFile, tools } from './tools.js'
import './lab.css'

const empty = { main: '', other: '', sample: false, error: '', report: null }
const now = () => Math.floor(Date.now() / 1000)

function Editor({ name, label, value, hint, rows, onEdit, onFile, onError, invalidate, maxBytes = MAX_INPUT }) {
  const input = useRef(null)
  const generation = useRef(0)
  const id = 'lab-' + name
  useEffect(() => () => { generation.current++ }, [])

  async function load(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const ticket = ++generation.current
    const stamp = invalidate.current
    try {
      check(file.size > 0 && file.size <= maxBytes, 'Open a nonempty public file of at most ' + (maxBytes / 1024) + ' KiB.')
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (ticket !== generation.current || stamp !== invalidate.current) return
      check(!text.includes('\0'), 'Open a UTF-8 text file containing public JSON or hex.')
      onFile({ field: name, text: textWithinLimit(text, maxBytes) })
    } catch (error) {
      if (ticket === generation.current && stamp === invalidate.current) {
        onError(error instanceof TypeError || error instanceof DOMException
          ? 'The file could not be read as UTF-8. Your previous input is unchanged.'
          : error.message)
      }
    }
  }

  return (
    <div className="lab-field">
      <div className="lab-field-line">
        <label htmlFor={id}>{label}</label>
        <input ref={input} hidden type="file" accept=".json,.txt,.hex,application/json,text/plain" onChange={load} />
        <button type="button" className="lab-link" aria-label={'Open file for ' + label} onClick={() => input.current.click()}>Open file</button>
      </div>
      <textarea id={id} rows={rows} value={value} aria-describedby={id + '-hint'}
        autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
        onChange={event => {
          generation.current++
          onEdit(event.target.value)
        }} />
      <p className="lab-help" id={id + '-hint'}>{hint}</p>
    </div>
  )
}

function Facts({ facts }) {
  return (
    <dl className="lab-facts">
      {Object.entries(facts).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function EvidenceTable({ report }) {
  const [offset, setOffset] = useState(0)
  const { headers, rows } = report.table
  if (rows.length === 0) return null
  const size = 25
  const end = Math.min(rows.length, offset + size)
  return (
    <>
      {rows.length > size && (
        <div className="lab-pages">
          <button type="button" disabled={!offset} onClick={() => setOffset(offset - size)}>Previous</button>
          <span role="status">{offset + 1}–{end} of {rows.length}</span>
          <button type="button" disabled={end === rows.length} onClick={() => setOffset(offset + size)}>Next</button>
        </div>
      )}
      <table className="lab-table" data-layout={report.method.split('-')[0]} aria-label={report.title}>
        <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
        <tbody>
          {rows.slice(offset, end).map((cells, i) => (
            <tr key={offset + i}>
              {cells.map((value, j) => (
                <td data-field={headers[j]} key={headers[j]}>
                  <span className="lab-cell-label" aria-hidden="true">{headers[j]}</span>
                  <span className="lab-cell-value">{value}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

function ReportExport({ report, name }) {
  const [includeIds, setIncludeIds] = useState(false)
  const [includeFacts, setIncludeFacts] = useState(true)
  const [failed, setFailed] = useState(false)
  const text = summaryFile(report, includeIds, includeFacts)
  function save() {
    setFailed(false)
    let url
    try {
      url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'covex-test-' + name + '.json'
      document.body.append(link)
      try { link.click() } finally { link.remove() }
    } catch {
      setFailed(true)
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  }
  return (
    <details className="lab-disclosure lab-export">
      <summary>Review and export</summary>
      <p className="lab-help">This summary stays on this device. Review its contents before sharing.</p>
      <label><input type="checkbox" checked={includeFacts} onChange={event => setIncludeFacts(event.target.checked)} /> Include measurements</label>
      <label><input type="checkbox" checked={includeIds} onChange={event => setIncludeIds(event.target.checked)} /> Include public identifiers</label>
      <pre tabIndex={0} aria-label="Export preview">{text}</pre>
      <button type="button" onClick={save}>Download JSON</button>
      {failed && <p role="alert">Download unavailable. Select and copy the preview to save it manually.</p>}
    </details>
  )
}

function Results({ tool, report, heading }) {
  if (!report) return (
    <div className="lab-guide">
      <h2>{tool.context}</h2>
      <p>{tool.detail}</p>
      <p>{tool.limit}</p>
    </div>
  )
  return (
    <article aria-labelledby="lab-result-heading">
      <h2 id="lab-result-heading" ref={heading} tabIndex={-1}>{report.title}</h2>
      <p className="lab-help">Checked locally at <time dateTime={report.checkedAt}>{report.checkedAt.slice(11, 19)} UTC</time></p>
      <p className="lab-help">{report.description}</p>
      <Facts facts={report.facts} />
      {report.table && <EvidenceTable report={report} />}
      {report.wireCommand && (
        <details className="lab-disclosure lab-helper">
          <summary>Read a saved reply</summary>
          <p>Use Python 3 and a public, unframed GetServerInfo reply in <code>response.bin</code>. Run this from the repository root with the matching request ID.</p>
          <pre tabIndex={0} aria-label="Wire reader command">{report.wireCommand}</pre>
          <p>Paste the summary into the first field. If the ID or target differs, check the original capture. Remove the temporary file when finished.</p>
        </details>
      )}
      {tool.key === 'script' && supportsComparison(report.network) && (
        <details className="lab-disclosure lab-helper">
          <summary>Compare with the standalone engine</summary>
          {report.helper ? (
            <>
              <p>Save just the public hex digits in <code>public.hex</code> at the repository root. Build the helper there with Rust 1.95 or later and its locked dependencies cached.</p>
              <pre tabIndex={0} aria-label="Build offline">cargo build --manifest-path scripts/tn14-lab/Cargo.toml --release --locked --offline</pre>
              <p>Run the command locally. It checks the file against the script digest before comparing the two settings.</p>
              <pre tabIndex={0} aria-label="Local comparison command">{report.helper}</pre>
              <p>Paste the JSON output into Native comparison and decode again. A rejection or exhausted budget is a recorded result. If the file changed, decode its current bytes first.</p>
              <p>Delete the temporary file when finished. Nothing runs from this page.</p>
            </>
          ) : (
            <p>This script uses instructions outside the offline helper’s limited profile. Static inspection remains available.</p>
          )}
        </details>
      )}
      <details className="lab-disclosure" open={tool.key === 'journal'}>
        <summary>{tool.key === 'journal' ? 'Decoded fields' : 'Public identifiers'}</summary>
        <dl className="lab-values">
          {Object.entries(report.identifiers).map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>
          ))}
        </dl>
      </details>
      <ReportExport report={report} name={tool.key} />
    </article>
  )
}

function Panel({ tool, draft, change, environment, network, profile }) {
  const epoch = profile?.epoch ?? null
  const scope = [environment.service, profile?.reset, profile?.status].join('/')
  const [confirm, setConfirm] = useState(null)
  const [notice, setNotice] = useState('')
  const [expanded, setExpanded] = useState(Boolean(draft.other))
  const invalidation = useRef(0)
  const output = useRef(null)
  const warning = useRef(null)
  const keep = useRef(null)
  const opener = useRef(null)
  const nextFocus = useRef(null)
  useEffect(() => {
    if (nextFocus.current) {
      const field = nextFocus.current.current
      field?.focus()
      if (field instanceof HTMLTextAreaElement) {
        field.setSelectionRange(0, 0)
        field.scrollTop = 0
      }
      nextFocus.current = null
    }
  })

  function edit(field, value) {
    setConfirm(null)
    setNotice('')
    change(prev => ({ ...prev, [field]: value, sample: false, error: '', report: null }))
  }
  function showError(reason) {
    setConfirm(null)
    nextFocus.current = warning
    change(prev => ({ ...prev, error: reason, report: null }))
  }
  function replace(action) {
    invalidation.current++
    setConfirm(null)
    if (action.field) {
      edit(action.field, action.text)
      setNotice('File opened. Review the input before running the check.')
      nextFocus.current = { current: document.getElementById('lab-' + action.field) }
      return
    }
    const [main = '', other = ''] = action.create?.({ environment, network, now: now() }) || []
    change(() => ({ ...empty, main, other, sample: !!action.create }))
    setNotice(action.create ? 'Example loaded. Review the input before running the check.' : 'Inputs cleared.')
    nextFocus.current = { current: document.getElementById('lab-main') }
  }
  function request(action) {
    const changed = action.field ? draft[action.field] : draft.main || draft.other
    if (changed && !draft.sample) {
      invalidation.current++
      opener.current = document.activeElement
      nextFocus.current = keep
      setConfirm(action)
    } else replace(action)
  }
  function keepInput() {
    nextFocus.current = opener
    setConfirm(null)
  }
  function run(event) {
    event.preventDefault()
    invalidation.current++
    setConfirm(null)
    setNotice('')
    try {
      textWithinLimit(draft.main, tool.maxBytes)
      const checkedAt = new Date()
      const result = tool.inspect(draft.main, draft.other, { network, environment, now: Math.floor(checkedAt.getTime() / 1000) })
      const report = {
        ...result, checkedAt: checkedAt.toISOString(), sample: draft.sample,
        revision: environment.revision, network, profileEpoch: epoch, scope, source: environment.source,
        generation: (draft.report?.generation || 0) + 1,
      }
      nextFocus.current = output
      change(prev => ({ ...prev, error: '', report }))
    } catch (error) {
      showError(error.message)
    }
  }

  const report = draft.report
  const stale = report && reviewChanged(report, { network, revision: environment.revision, epoch, scope, tool: tool.key })
  const comparisonUnavailable = tool.key === 'script' && !supportsComparison(network)
  const other = tool.other && !comparisonUnavailable && (
    <Editor name="other" value={draft.other} label={tool.other} hint={tool.help} rows={tool.rows} maxBytes={tool.otherMaxBytes}
      onEdit={value => edit('other', value)} onFile={request} onError={showError} invalidate={invalidation} />
  )
  return (
    <div className="lab-area">
      <form className="lab-entry" onSubmit={run} aria-label={tool.title}>
        <Editor name="main" value={draft.main} label={tool.main} hint={tool.hint} maxBytes={tool.maxBytes}
          rows={tool.key === 'observations' ? 5 : 8}
          onEdit={value => edit('main', value)} onFile={request} onError={showError} invalidate={invalidation} />
        {comparisonUnavailable ? <p className="lab-help">{comparisonProfileHint}</p> : tool.optional ? (
          <details className="lab-disclosure" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
            <summary>{tool.other} <span>Optional</span></summary>
            {other}
          </details>
        ) : other}
        <div className="lab-actions">
          <button type="submit" className="lab-primary">{tool.action}</button>
          {tool.samples.map(([label, create]) => (
            <button type="button" className="lab-link" key={label} onClick={() => request({ label, create })}>{label}</button>
          ))}
          {(draft.main || draft.other) && (
            <button type="button" className="lab-link" onClick={() => request({ label: 'Clear' })}>Clear</button>
          )}
        </div>
        {confirm && (
          <div className="lab-replace" role="group" aria-labelledby="lab-replace-question"
            onKeyDown={event => { if (event.key === 'Escape') keepInput() }}>
            <p id="lab-replace-question">{confirm.field ? 'Replace this input with the file contents?' :
              confirm.create ? 'Replace the current input with this example?' : 'Clear the current input and result?'}</p>
            <button type="button" ref={keep} onClick={keepInput}>Keep input</button>
            <button type="button" onClick={() => replace(confirm)}>
              {confirm.field ? 'Use file' : confirm.create ? 'Use example' : 'Clear input'}
            </button>
          </div>
        )}
        {draft.error && <p className="lab-error" ref={warning} tabIndex={-1} role="alert">{draft.error}</p>}
        <p className="lab-note" role="status">{notice || (draft.sample && 'Example data. Nothing was sent.')}</p>
      </form>
      <section className="lab-reading" aria-label="Review result">
        {stale && <p role="status">The environment changed. Check this input again before exporting.</p>}
        <Results key={report?.generation || 'guide'} tool={tool} report={stale ? null : report} heading={output} />
      </section>
    </div>
  )
}

export default function Lab({ routeFragment = '', network, environment, navigate, offlineTools, hostedTools, guides }) {
  const available = offlineTools || hostedTools || tools
  const base = offlineTools ? '' : '/lab'
  const tool = available.find(item => '#' + item.key === routeFragment) ?? available[0]
  const [drafts, setDrafts] = useState({})
  const slot = network + '/' + tool.key
  const Guide = guides?.[tool.key]
  const profile = environment.status?.profiles?.find(entry => entry.id === network)

  function select(event, path) {
    if (event.button || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return
    if (navigate) {
      event.preventDefault()
      navigate(path)
    }
  }
  function change(update) {
    setDrafts(all => ({ ...all, [slot]: update(all[slot] || empty) }))
  }

  return (
    <section className="cv-lab" aria-labelledby="lab-heading">
      <nav className="lab-tabs" aria-label="Lab tools">
        {available.map(item => (
          <a key={item.key} href={base + '#' + item.key} onClick={event => select(event, base + '#' + item.key)}
            aria-current={tool === item ? 'page' : undefined}>{item.nav}</a>
        ))}
      </nav>
      <header className="lab-intro">
        <h1 id="lab-heading">{tool.title.replace('KCC-20', 'KCC‑20')}</h1>
        <p>{tool.intro}</p>
      </header>
      {Guide && <Guide key={'guide/' + slot} network={network} />}
      <Panel key={slot} {...{ environment, network, profile, tool, change }} draft={drafts[slot] || empty} />
      <p className="lab-privacy">Use public data only. Inputs stay in memory until you leave the Lab. No wallet or node is contacted.</p>
    </section>
  )
}
