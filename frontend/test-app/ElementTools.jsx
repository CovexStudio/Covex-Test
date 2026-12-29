import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { inspectElements, changeElement } from './elementTools.js'
import './elementTools.css'

const names = {
  h1: 'Heading', h2: 'Subheading', p: 'Paragraph', button: 'Button', div: 'Group',
  span: 'Text', ul: 'List', ol: 'Ordered list', li: 'List item', hr: 'Separator', br: 'Line break',
}
const labels = {
  apply: 'Changes applied. Run the preview to see them.',
  earlier: 'Moved one place up.', later: 'Moved one place down.',
  duplicate: 'Copy selected. Check ID selectors and JavaScript before previewing.',
  delete: 'Deleted. Use Undo to restore this element.',
}
const weights = ['100','200','300','400','500','600','700','800','900']
const alignments = ['start','center','end','left','right']

function caption(item) {
  const title = names[item.tag] || item.tag[0].toUpperCase() + item.tag.slice(1)
  const detail = (item.text || item.label || item.title || item.id || '').trim().replace(/\s+/g, ' ')
  return detail ? title + ' · ' + (detail.length > 48 ? detail.slice(0, 47) + '…' : detail) : title
}

function Typography({ styles, draft, change }) {
  const control = key => Object.hasOwn(draft, key) ? draft[key] : styles[key] || ''
  const setting = (key, title, choices) => {
    const current = control(key)
    return <label>{title}
      <select value={current} onChange={event => change(key, event.target.value)}>
        <option value="">From page</option>
        {current && !choices.includes(current) && <option value={current}>{current}</option>}
        {choices.map(option => <option value={option} key={option}>{option[0].toUpperCase() + option.slice(1)}</option>)}
      </select>
    </label>
  }
  const pixels = (key, title, range) => {
    const original = control(key)
    return <label>{title} (px)
      <input inputMode="numeric" placeholder={range} maxLength={3} autoComplete="off"
        value={original.replace(/^(\d+)px$/, '$1')} onChange={event => {
          const value = event.target.value
          change(key, /^\d+$/.test(value) ? value + 'px' : value)
        }}/>
    </label>
  }
  const color = control('color')
  return <div className="et-grid">
    {pixels('font-size', 'Font size', '10–128')}
    {setting('font-weight', 'Weight', weights)}
    {setting('text-align', 'Alignment', alignments)}
    <div className="et-color">
      <label>Color
        <input placeholder="#rrggbb" autoComplete="off" spellCheck={false} value={color}
          onChange={event => change('color', event.target.value)}/>
      </label>
      <input type="color" aria-label="Choose a color" value={/^#[0-9a-f]{6}$/i.test(color) ? color : '#69e3cb'}
        onChange={event => change('color', event.target.value)}/>
    </div>
    {pixels('padding', 'Padding', '0–256')}
    {pixels('margin-block', 'Vertical margin', '0–256')}
  </div>
}

function EditDialog({item, deleting, cancel, commit}) {
  const box = useRef(null)
  const heading = useId()
  const [values, setValues] = useState({})
  const [styles, setStyles] = useState({})
  const [issue, setIssue] = useState('')
  useLayoutEffect(() => {
    const dialog = box.current
    const focus = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (focus?.isConnected) focus.focus({ preventScroll: true })
    }
  }, [])

  const changedStyles = Object.fromEntries(Object.entries(styles).filter(([key, value]) => value !== (item.styles[key] || '')))
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== item[key]))
  if (Object.keys(changedStyles).length) changes.styles = changedStyles
  const bind = key => ({
    value: values[key] ?? item[key],
    onChange: event => { setIssue(''); setValues({ ...values, [key]: event.target.value }) },
  })
  const action = () => {
    try {
      commit(deleting ? { op: 'delete' } : { op: 'apply', ...changes })
    } catch (error) {
      setIssue(error.message)
    }
  }
  return <dialog ref={box} className="et-dialog wk-dialog tc-dialog" aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); cancel() }}>
    <h2 id={heading}>{deleting ? 'Delete element?' : 'Edit element'}</h2>
    <p><bdi>{caption(item)}</bdi> · HTML line {item.line}</p>
    {deleting ? <p>This removes the selected markup and everything inside it. Review custom CSS and JavaScript references after deleting.</p> :
      <div className="et-content">
        {item.text !== null
          ? <label>Element text<textarea rows={3} maxLength={32768} {...bind('text')}/></label>
          : <p>Use HTML for nested text and special markup.</p>}
        <div className="et-grid">
          {item.title !== null && <label>Title<input maxLength={1024} autoComplete="off" {...bind('title')}/></label>}
          {item.label !== null && <label>Accessible label<input maxLength={1024} autoComplete="off" {...bind('label')}/></label>}
        </div>
        {item.styles ? <>
          <div><h3>Type and spacing</h3><p>These are inline settings. Clear a value to use the page styles.</p></div>
          <Typography styles={item.styles} draft={styles} change={(key, value) => {
            setIssue(''); setStyles({ ...styles, [key]: value })
          }}/>
        </> : <p>Use HTML to edit custom inline styles.</p>}
      </div>}
    {issue && <p role="alert">{issue}</p>}
    <div className="tc-dialog-actions">
      <button type="button" onClick={cancel}>Cancel</button>
      <button type="button" className={deleting ? 'et-delete' : 'wk-primary'} onClick={action}
        disabled={!deleting && !Object.keys(changes).length}>{deleting ? 'Delete element' : 'Apply changes'}</button>
    </div>
  </dialog>
}

// Mount in the Design branch of Workshop.Interface:
// <ElementTools files={project.files} onChange={write} />
// One synchronous onChange(nextFiles) for one confirmed edit. Workshop owns
// undo, redo, preview invalidation, project changes and persistence.
export default function ElementTools({files, onChange}) {
  const { items, restricted, reason } = useMemo(() => inspectElements(files), [files])
  const [choice, setChoice] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [feedback, setFeedback] = useState(null)
  const headline = useRef(null)
  const index = Math.min(choice, items.length - 1)
  const item = items[index]
  const current = feedback?.files === files ? feedback : null

  function commit(change) {
    const result = changeElement(files, item, change)
    onChange(result.files)
    setChoice(result.index)
    setDialog(null)
    setFeedback({ files: result.files, message: labels[change.op] })
    if (change.op === 'delete' || change.op === 'earlier' || change.op === 'later') {
      requestAnimationFrame(() => headline.current?.focus())
    }
  }
  function handle(op) {
    setFeedback(null)
    if (op === 'apply' || op === 'delete') {
      setDialog({ item, deleting: op === 'delete' })
      return
    }
    try { commit({op}) }
    catch (error) { setFeedback({files, error: error.message}) }
  }
  if (!item && !reason && !current) return null
  return <details className="et">
    <summary ref={headline}>Arrange and edit{items.length ? ' (' + items.length + ')' : ''}</summary>
    {item && <div className="et-content">
      <label>Selected element
        <select value={index} onChange={event => {
          setChoice(Number(event.target.value)); setFeedback(null)
        }}>
          {items.map((entry, n) => <option key={entry.from} value={n}>
            {n + 1 + '. ' + '\u2002'.repeat(Math.min(entry.depth, 6)) + caption(entry)}
          </option>)}
        </select>
      </label>
      <p className="et-location"><code dir="ltr">&lt;{item.tag}{item.id && ' #' + item.id}&gt;</code> · Line {item.line}
        {item.className && <> · Class <bdi>{item.className}</bdi></>}</p>
      <div role="group" aria-label="Element actions" className="et-actions">
        <button type="button" onClick={() => handle('apply')}>Edit</button>
        <button type="button" onClick={() => handle('earlier')} disabled={!item.earlier}>Move up</button>
        <button type="button" onClick={() => handle('later')} disabled={!item.later}>Move down</button>
        <button type="button" onClick={() => handle('duplicate')}>Duplicate</button>
        <button type="button" onClick={() => handle('delete')}>Delete</button>
      </div>
      {restricted && <p>Only supported elements are listed. Custom markup stays in HTML.</p>}
      {dialog?.item === item && <EditDialog item={item} deleting={dialog.deleting} commit={commit} cancel={() => setDialog(null)}/>}
    </div>}
    {reason && <p>{reason}</p>}
    {current?.message && <p role="status">{current.message}</p>}
    {current?.error && <p role="alert">{current.error}</p>}
  </details>
}
