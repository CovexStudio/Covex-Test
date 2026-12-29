import { useState } from 'react'
import { sourceTypes } from '../src/lib/editableSource.js'
import { assemble, simulate, reviewOutputs, programIdentity } from './rehearsal.js'
import { previewSource } from './drafts.js'
import TestPreview from './TestPreview.jsx'
import ElementTools from './ElementTools.jsx'

const codeProps={className:'wk-code',spellCheck:false,autoCorrect:'off',autoCapitalize:'none',translate:'no'}
const languages={html:'HTML',css:'CSS',js:'JavaScript'}
const files={html:'index.html',css:'style.css',js:'app.js'}

export function Rules({project,patch,environment,artifact,setArtifact,record}) {
  const [issue,setIssue]=useState('')
  const [argument,setArgument]=useState('')
  const [run,setRun]=useState(null)
  const [report,setReport]=useState(null)
  const {program}=project
  const current=artifact?.identity===programIdentity(program)
  const compiled=current?artifact:null
  const change=part=>{
    patch({program:{...program,...part}})
    setRun(null)
    setReport(null)
    setArtifact(null)
    setIssue('')
  }
  function compile(){
    setIssue('');setRun(null);setArtifact(null);setReport(null)
    try{
      const decision=environment.decision('compile')
      if(!decision.allowed) throw Error(decision.reason)
      const built=assemble(program)
      setArtifact(built)
      record('Compilation','Assembled',built.hex.length/2+' bytes',built.scriptId)
    } catch (error) { setIssue(error.message) }
  }
  function execute(){
    setIssue('');setRun(null)
    try{
      const decision=environment.decision('simulate')
      if(!decision.allowed)throw Error(decision.reason)
      const result=simulate(program,compiled,argument)
      setRun(result)
      record('Number model',result.result==='allow'?'Allowed':'Refused',result.reason,result.scriptId)
    }catch(error){setIssue(error.message)}
  }
  function keep(){
    if(!argument || !run || project.cases.length>=40)return
    if(project.cases.some(c=>c.argument===argument && c.expected===run.result)){
      setIssue('This check is already saved with the project.')
      return
    }
    const check={name:'Input '+argument,argument,expected:run.result}
    patch({cases:[...project.cases,check]})
    setIssue('');setReport(null)
  }
  function runChecks(){
    setReport(null);setIssue('')
    try{
      if(!environment.decision('simulate').allowed)throw Error('Local simulation is unavailable.')
      const outcomes=project.cases.map(item=>simulate(program,compiled,item.argument).result)
      setReport(outcomes)
      const exact=outcomes.filter((result,i)=>result===project.cases[i].expected).length
      record('Saved checks',exact===outcomes.length?'Matched':'Review differences',
        exact+' of '+outcomes.length+' matched the expected result.',compiled.scriptId)
    }catch(error){setIssue(error.message)}
  }
  return <div className="wk-pair">
    <section className="wk-stack" aria-labelledby="rules-title">
      <div className="wk-line">
        <h2 id="rules-title">Rules</h2>
        <select aria-label="Source language" value={program.language} onChange={e=>change({language:e.target.value})}>
          {Object.entries(sourceTypes).map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <textarea {...codeProps} rows="6" placeholder={program.language==='script'?'Example: 7 OpEqual':'Enter source'} aria-label="Rule source" data-testid="test-rules" value={program.source}
        onChange={e=>change({source:e.target.value})}/>
      {program.language==='script'?<>
        <div className="wk-row">
          <button className="wk-primary" onClick={compile}>Compile script</button>
          <span>{compiled?compiled.hex.length/2+' bytes assembled':'No current build'}</span>
        </div>
        <p>Use Kaspa assembly or complete hex. Try <code>7 OpEqual</code> with 7 and 8 in Local simulation.</p>
      </>:<p>{sourceTypes[program.language]} source is editable. Compilation needs a separately verified compiler for this environment. Export the source to continue.</p>}
      {compiled&&<section aria-label="Compiler output" className="wk-stack">
        <h3>Script bytes</h3>
        <output className="wk-output" data-testid="compiled-script">{compiled.hex}</output>
        <p>{compiled.instructionCount} instructions. Assembly alone cannot establish that a node will accept a transaction.</p>
        <details><summary>Inspect instructions and checksum</summary>
          <code className="wk-output">SHA-256 {compiled.scriptId}</code>
          <div className="wk-inspection" role="region" aria-label="Instruction listing" tabIndex={0}>
            {compiled.rows.map(([at,byte,name,note])=><div key={at}><code>{at} · {byte} · {name}</code> {note}</div>)}
          </div>
        </details>
        {compiled.limitation&&<p role="status">{compiled.limitation} <a href="/lab#script">Open script inspection</a></p>}
      </section>}
    </section>
    <section id="simulation" className="wk-stack" aria-labelledby="simulation-title">
      <h2 id="simulation-title">Local simulation</h2>
      <p>Run a numeric rule with one public input or an empty stack. No wallet, contract state or network is involved.</p>
      <label>Starting number
        <input inputMode="numeric" value={argument} autoComplete="off" maxLength="10"
          onChange={e=>{setArgument(e.target.value);setRun(null);setIssue('')}}/>
      </label>
      {compiled&&!compiled.limitation?<div className="wk-row"><button onClick={execute}>Run simulation</button>
        {run&&argument&&project.cases.length<40&&<button onClick={keep}>Keep this check</button>}</div>
        :<p>{compiled?'The local model cannot execute this script.':'Compile the current rules to run a check.'}</p>}
      {issue&&<p role="alert">{issue}</p>}
      {run&&<section className="wk-stack">
        <p className="wk-result" role="status"><strong>{run.result==='allow'?'Allowed by the model':'Refused by the model'}</strong> {run.reason}</p>
        <details><summary>Step through the stack</summary>
          <div className="wk-inspection" role="region" tabIndex={0} aria-label="Stack trace">
            {run.trace.map(t=><div key={t.at}><code>{t.at} · {t.name}</code> {t.stack.join('  ')||'Empty stack'}</div>)}
          </div>
        </details>
      </section>}
      {project.cases.length>0&&<section className="wk-stack" aria-label="Public checks">
        <h3>Saved checks</h3>
        {project.cases.map((c,i)=><div className="wk-line" key={i}>
          <div>{c.name} <span>{c.name==='Input '+c.argument?'':'Input '+c.argument+' · '}Expected {c.expected}</span>
            {report&&<strong> · {report[i]===c.expected?'Matched':'Received '+report[i]}</strong>}</div>
          <button aria-label={'Remove '+c.name} onClick={()=>{
            patch({cases:project.cases.filter((_,idx)=>idx!==i)})
            setReport(null)
          }}>Remove</button>
        </div>)}
        {compiled&&!compiled.limitation&&<button onClick={runChecks}>Run saved checks</button>}
      </section>}
    </section>
  </div>
}

function escape(text) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
}
export function Interface({project,patch,design}) {
  const [tab,setTab]=useState('html')
  const [type,setType]=useState('h1')
  const [text,setText]=useState('')
  const [tone,setTone]=useState('#69e3cb')
  const [width,setWidth]=useState('Full')
  const [history,setHistory]=useState({past:[],future:[]})
  const [notice,setNotice]=useState('')
  const [sample,setSample]=useState({state:'Draft',amount:'0'})
  const values=previewSource(project)
  function write(next,remember=true){
    if(remember)setHistory(h=>({past:[...h.past.slice(-19),project.files],future:[]}))
    patch({files:next})
  }
  function replace(id,value){
    const path=files[id]
    write({...project.files,[path]:{text:value}})
  }
  function undo(redo=false){
    const from=redo?'future':'past', to=redo?'past':'future'
    if(!history[from].length)return
    write(history[from].at(-1),false)
    setHistory({...history,[from]:history[from].slice(0,-1),[to]:[...history[to],project.files]})
  }
  function insert(){
    if(!text.trim()){setNotice('Write the text for this element first.');return}
    const id='element-'+crypto.getRandomValues(new Uint32Array(1))[0].toString(16)
    const html='<'+type+' id="'+id+'">'+escape(text)+'</'+type+'>'
    const original=project.files['index.html'].text
    const combined=values.wrapped?original.replace(/<script src="app\.js"><\/script>\s*<\/body>\s*<\/html>\s*$/i,tail=>html+'\n'+tail)
      : original+(original&& !original.endsWith('\n')?'\n':'')+html+'\n'
    const nextCss=values.css+(values.css?'\n':'')+'#'+id+' { color: '+tone+'; }'
    write({...project.files,'index.html':{text:combined},'style.css':{text:nextCss}})
    setText('');setTab('html');setNotice('Added to HTML and CSS. Run the preview to see the change.')
  }
  return <div className="wk-pair">
    <section className="wk-stack">
      <div className="wk-line"><h2>{design?'Page elements':'Interface source'}</h2>
        <div className="wk-row">
          <button onClick={()=>undo()} disabled={!history.past.length}>Undo</button>
          <button onClick={()=>undo(true)} disabled={!history.future.length}>Redo</button>
        </div>
      </div>
      {design&&<>
        <div className="wk-row wk-fields">
          <label>Element<select value={type} onChange={e=>setType(e.target.value)}>
            <option value="h1">Heading</option><option value="h2">Subheading</option><option value="p">Paragraph</option><option value="button">Button</option>
          </select></label>
          <label>Text color<input type="color" value={tone} onChange={e=>setTone(e.target.value)}/></label>
        </div>
        <label>Text<input value={text} maxLength="500" onChange={e=>setText(e.target.value)}/></label>
        <div className="wk-row"><button onClick={insert}>Add element</button>
          <span>Buttons need a handler in JavaScript.</span></div>
        <ElementTools files={project.files} onChange={write}/>
        {notice&&<p role="status">{notice}</p>}
      </>}
      <div className="wk-row wk-tabs" role="group" aria-label="Source file">
        {Object.keys(languages).map(id=><button key={id} aria-pressed={tab===id} onClick={()=>setTab(id)}>{languages[id]}</button>)}
      </div>
      <textarea key={tab} {...codeProps} aria-label={languages[tab]+' source'} rows={design?7:16} data-testid={'test-'+tab}
        value={project.files[files[tab]].text} onChange={e=>replace(tab,e.target.value)}/>
      <p>Only the three open source files are used in this preview. Extra project files stay in your export.</p>
    </section>
    <section id="preview" className="wk-stack">
      <div className="wk-line"><h2>Preview</h2>
        <select aria-label="Preview width" value={width} onChange={e=>setWidth(e.target.value)}>
          {['Full','320','390','768'].map(k=><option key={k} value={k}>{k==='Full'?'Fit panel':k+' px maximum'}</option>)}
        </select>
      </div>
      <div className="wk-row wk-fields">
        <label>Sample state<input value={sample.state} maxLength="80" onChange={e=>setSample({...sample,state:e.target.value})}/></label>
        <label>Sample amount<input value={sample.amount} inputMode="decimal" onChange={e=>setSample({...sample,amount:e.target.value})}/></label>
      </div>
      {values.wrapped&&<p>The standard Studio wrapper is omitted here. The original HTML stays in your project.</p>}
      <div data-preview-width={width}>
        <TestPreview html={values.html} css={values.css} js={values.js} mock={sample}/>
      </div>
    </section>
  </div>
}

const terms={available:'Input amount',recipient:'Recipient amount',continuing:'Continuing balance',change:'Change',fee:'Fee'}
export function Review({recovery,record,environment}) {
  const kind=recovery?'Recovery':'Claim'
  const [input,setInput]=useState({kind,available:'3',recipient:recovery?'2.99975':'1.725',continuing:recovery?'0':'1.15475',change:recovery?'0':'0.12',fee:'0.00025'})
  const [result,setResult]=useState(null)
  const [issue,setIssue]=useState('')
  const check=()=>{
    setIssue('');setResult(null)
    try{
      const decision=environment.decision('review')
      if(!decision.allowed)throw Error(decision.reason)
      const summary=reviewOutputs(input)
      setResult(summary)
      record(kind+' rehearsal','Balanced',summary.units+' input units reconciled.')
    }catch(error){setIssue(error.message)}
  }
  return <section className="wk-stack" id="review">
    <h2>{recovery?'Rehearse a full recovery':'Rehearse a claim'}</h2>
    <p>Use sample amounts with up to eight decimal places. One unit is 0.00000001. The fee is an input you choose. This checks arithmetic only.</p>
    <div className="wk-amounts">
      {Object.entries(terms).map(([id,label])=><label key={id}>{label}
        <input type="text" inputMode="decimal" autoComplete="off" value={input[id]} onChange={e=>{
          setInput({...input,[id]:e.target.value});setResult(null);setIssue('')
        }}/>
      </label>)}
    </div>
    <div className="wk-row"><button className="wk-primary" onClick={check}>Check outputs</button></div>
    {issue&&<p role="alert">{issue}</p>}
    {result&&<div className="wk-stack wk-result" role="status">
      <strong>Balanced to the last unit</strong>
      <div className="wk-amounts">{Object.entries(terms).map(([id,label])=><div key={id}>{label}<code>{result[id]}</code></div>)}</div>
      <span>{result.units} units accounted for. No fee was charged.</span>
    </div>}
    <p>{recovery?'A full recovery leaves no continuing balance.':'Check that the remaining balance can satisfy the next spending rule.'} This rehearsal cannot establish ownership, verify a deadline or release funds.</p>
  </section>
}
