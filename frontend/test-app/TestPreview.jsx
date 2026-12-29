import { useLayoutEffect, useRef, useState } from 'react'
import { previewPacket } from './previewProgram.js'

const explanations = Object.freeze({
  unavailable: 'The isolated preview could not start. Reload this page after exporting your edits.',
  markup: 'Use headings, text, lists, tables, sections or buttons. Remove links, event attributes, scripts and embedded content.',
  styles: 'Use local CSS rules without imports, URLs, comments, escapes, transitions or animations.',
  element: 'A selector could not find a matching element. Check the ID or class in your HTML.',
  button: 'Bind each click handler to a button with one to 24 operations.',
  instructions: 'The preview reached an unsupported instruction or its operation limit. Simplify the script and rerun.',
  size: 'The page exceeds the preview limits. Reduce nesting, page length or the size of generated values.',
})

function IsolatedView({ packet }) {
  const [outcome, setOutcome] = useState('starting')
  const frame = useRef(null)

  useLayoutEffect(() => {
    let channel
    let received = false
    const timeout = setTimeout(() => {
      stop()
      setOutcome('unavailable')
    }, 5000)

    function stop() {
      clearTimeout(timeout)
      window.removeEventListener('message', connect)
      channel?.close()
      channel = null
    }

    function connect(event) {
      // Only the specific opaque child may supply the one-use private port.
      // Neither window receives source, generic commands or a wildcard reply.
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== 'null' ||
        event.data !== 'covex-test-preview-port-v1' || event.ports.length !== 1) return
      window.removeEventListener('message', connect)
      channel = event.ports[0]
      channel.onmessage = ({ data }) => {
        if (!channel) return
        const result = data && typeof data === 'object' && Object.keys(data).length === 1 && data.outcome
        if (!received && result === 'rendered') {
          received = true
          clearTimeout(timeout)
          setOutcome('rendered')
        } else {
          stop()
          setOutcome(typeof result === 'string' && Object.hasOwn(explanations, result) ? result : 'unavailable')
        }
      }
      channel.postMessage(packet)
    }

    window.addEventListener('message', connect)
    return stop
  }, [packet])

  if (Object.hasOwn(explanations, outcome)) return <p role="alert">{explanations[outcome]}</p>
  return (
    <>
      <p role="status">{outcome === 'rendered' ? 'Local preview with sample data' : 'Opening isolated preview…'}</p>
      <iframe ref={frame} title="Local interface preview" className="tc-preview-frame" sandbox="allow-scripts"
        referrerPolicy="no-referrer" src="/preview.html" />
    </>
  )
}

export default function TestPreview({ html = '', css = '', js = '', mock }) {
  const [run, setRun] = useState(null)
  const [issue, setIssue] = useState('')
  const version = useRef(0)
  const current = run?.packet && run.packet.html === html && run.packet.css === css && run.js === js &&
    run.packet.mock.amount === (mock?.amount ?? '0') && run.packet.mock.state === (mock?.state ?? 'Draft')
  if (run?.packet && !current) setRun({ stale: true })

  function start() {
    try {
      const packet = previewPacket({ html, css, js, mock })
      setRun({ js, packet, version: ++version.current })
      setIssue('')
    } catch (error) {
      setRun(null)
      setIssue(error.message)
    }
  }

  return (
    <section className="tc-preview" aria-label="Local preview">
      <div className="tc-preview-actions">
        <button type="button" onClick={start}>{current ? 'Restart preview' : 'Run preview'}</button>
        {current && <button type="button" onClick={() => setRun(null)}>Close preview</button>}
      </div>
      <p>Use sample data only. This preview has no wallet, network or access to saved projects.</p>
      <details>
        <summary>Supported HTML, CSS and JavaScript</summary>
        <p>Use a simple page with headings, sections, lists, tables or buttons. Keep styling in local CSS. External files, forms, inline scripts and links are unavailable.</p>
        <p>The preview reads a limited set of JavaScript instructions. Select an ID or class, update text, increment a local counter or handle a button click. Access sample strings through <code>mock.state</code> and <code>mock.amount</code>.</p>
        <pre><code>{'const button = document.querySelector("#show")\nconst result = document.getElementById("result")\nbutton.addEventListener("click", () => {\n  result.textContent = mock.state\n})'}</code></pre>
        <p>Use up to 32 KiB of HTML, 16 KiB of CSS and 8 KiB of JavaScript. Export your source to run a full JavaScript application in your own isolated environment.</p>
      </details>
      {issue && <p role="alert">{issue}</p>}
      {run && !current && <p role="status">Source changed. Run a fresh preview to see your edits.</p>}
      {current && <IsolatedView key={run.version} packet={run.packet} />}
    </section>
  )
}
