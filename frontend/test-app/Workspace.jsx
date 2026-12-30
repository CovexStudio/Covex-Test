import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { blankSource, reviewSource, readEditable, EDITABLE_LIMIT, sourceTypes } from '../src/lib/editableSource.js'
import { NETWORKS } from './environment.js'
import { listDrafts, loadDraft, saveDraftSafely, resetDraftsSafely, freshId, downloadText, projectFilename } from './drafts.js'
import { Catalog, Profile, Diagnostics, ActivityLog } from './WorkspaceViews.jsx'
import { Rules, Interface, Review } from './Workshop.jsx'
import Lab from './lab/Lab.jsx'
import { hostedGuides, hostedTools } from './lab/extra/hostedTools.js'
import './projects.css'

const editorTitles={'/build':'Build','/design':'Design','/studio':'Studio'}
const initial=()=>({project:blankSource(),id:freshId(),stored:null,dirty:false})
const fallback='Browser storage is unavailable. You can still edit and export this project.'
function drafts(network) {
  try {return listDrafts(localStorage,network)}
  catch{return {items:[],damaged:[],offline:true}}
}

function Confirm({title,children,close}) {
  const box=useRef(null)
  useLayoutEffect(()=>{
    const dialog=box.current
    const focus=document.activeElement
    dialog.showModal()
    return ()=>{
      dialog.close()
      if(focus?.isConnected)focus.focus({preventScroll:true})
    }
  },[])
  return <dialog ref={box} className="tc-dialog wk-dialog" aria-labelledby="wk-confirmation" onCancel={e=>{e.preventDefault();close()}}>
    <h2 id="wk-confirmation">{title}</h2>
    {children}
  </dialog>
}

function Transfer({copy,network,importing,complete,close}) {
  const [checked,setChecked]=useState(false)
  const {project,checksum,references,bytes}=copy
  return <Confirm title={importing?'Review incoming source':'Review editable project'} close={close}>
    <p>{project.name} · {sourceTypes[project.program.language]} · {bytes.toLocaleString('en-US')} bytes</p>
    <p>{importing?'A fresh draft will open under '+NETWORKS[network]+'. Rebuild and test every rule again.':
      'Only source, local files and public checks are included. Keep keys, private inputs and account information out of your files.'}</p>
    <details>
      <summary>Review {Object.keys(project.files).length} files and rules</summary>
      <p>{project.cases.length} saved checks</p>
      <code className="wk-output">{checksum}</code>
      <pre className="wk-output">{copy.text}</pre>
    </details>
    {references.length>0&&<div className="wk-warning">
      <strong>Check the destination before reuse</strong>
      {references.map(r=><p key={r.kind+r.field}>{r.field} · {r.kind}</p>)}
      <p>Replace incompatible references in the editor. No address or network is changed automatically.</p>
    </div>}
    <label className="wk-check"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>
      I reviewed the source and its references. The project includes no private information.</label>
    <div className="tc-dialog-actions">
      <button onClick={close}>Cancel</button>
      <button className="wk-primary" disabled={!checked} onClick={complete}>
        {importing?'Import as new draft':'Download editable project'}
      </button>
    </div>
  </Confirm>
}

function Saved({scope,rows,open,limit=false}) {
  const [term,setTerm]=useState('')
  const matches=rows.items.filter(r=>[r.name,r.id,r.checksum,sourceTypes[r.language]].join(' ').toLowerCase().includes(term.trim().toLowerCase()))
  return <section className="wk-stack">
    <div className="wk-line">
      <h2>{limit?'Recent projects':'Saved in this browser'}</h2>
      {limit&&rows.items.length>3&&<a href="/explore">View all</a>}
    </div>
    {!limit&&<label>Find a project<input type="search" value={term} onChange={e=>setTerm(e.target.value)} placeholder="Name, language or checksum"/></label>}
    {rows.offline&&<p role="status">{fallback}</p>}
    {rows.damaged.length>0&&<p role="alert">{rows.damaged.length} saved records could not be read. The originals are unchanged.</p>}
    {matches.length>0?<div className="wk-saved">
      {matches.slice(0,limit?3:matches.length).map(item=><div key={item.id}>
        <button onClick={()=>open(item.id)}>{item.name}</button>
        <span>{sourceTypes[item.language]} · {scope.id===item.id?'Open draft':new Date(item.savedAt).toLocaleDateString()}</span>
        {!limit&&<details><summary>Source checksum</summary><code>{item.checksum}</code></details>}
      </div>)}
    </div>:!rows.offline&&<p>{term?'No matching projects.':'No saved projects yet.'}</p>}
  </section>
}

export default function Workspace(props) {
  const [sessions,setSessions]=useState({})
  const remember=(profile,value)=>setSessions(s=>({...s,[profile]:value}))
  const otherDirty=Object.entries(sessions).some(([network,value])=>network!==props.network&&value?.scope.dirty)
  return <Session otherDirty={otherDirty} key={props.network} {...props} cached={sessions[props.network]} remember={remember}/>
}

function Session({route,routeFragment,navigate,environment,network,selectNetwork,registerNetworkSwitch,registerExport,theme,addressShared,cached,remember,otherDirty}) {
  const [scope,setScope]=useState(()=>cached?.scope||initial())
  const [rows,setRows]=useState(()=>drafts(network))
  const [events,setEvents]=useState(()=>cached?.events||[])
  const [artifact,setArtifact]=useState(null)
  const [dialog,setDialog]=useState(null)
  const [notice,setNotice]=useState('')
  const [issue,setIssue]=useState('')
  const input=useRef(null)
  const load=useRef(null)
  const storageJob=useRef(null)
  const {project,dirty}=scope
  // Ignore a pending lock when the user has left the editor, closed the
  // confirmation, switched profiles or continued editing during the request.
  useLayoutEffect(()=>()=>{
    storageJob.current=null
    // File.arrayBuffer cannot be cancelled. Retire the ticket before a
    // late read can reopen a review over the next page or newer edits.
    load.current?.finish()
    load.current=null
  },[scope,route,dialog])
  useLayoutEffect(()=>()=>setDialog(null),[route])
  const onEditor=Object.hasOwn(editorTitles,route)
  const notify=msg=>{setIssue('');setNotice(msg)}
  const fail=msg=>{setNotice('');setIssue(msg)}
  const close=()=>setDialog(null)
  const download=useCallback(()=>{
    const gate=environment.decision('export')
    if(!gate.allowed)throw Error(gate.reason)
    setDialog({type:'export',copy:reviewSource(project)})
    return true
  },[project,environment])
  useLayoutEffect(()=>registerExport(download),[registerExport,download])
  useEffect(()=>{
    const refresh=event=>{
      if(!event.key||event.key.startsWith('covex.test.v1.editor-'+network+'.'))setRows(drafts(network))
    }
    window.addEventListener('storage',refresh)
    return ()=>window.removeEventListener('storage',refresh)
  },[network])
  useEffect(()=>{
    if(!dirty&&!otherDirty)return
    const protect=e=>{e.preventDefault();e.returnValue=true}
    window.addEventListener('beforeunload',protect)
    return ()=>window.removeEventListener('beforeunload',protect)
  },[dirty,otherDirty])
  useEffect(()=>{
    const requests=load
    return ()=>requests.current?.finish()
  },[])
  function invalidate(){
    storageJob.current=null
    environment.invalidate()
    load.current=null
    setArtifact(null)
  }
  const changeNetwork=useCallback(next=>{
    if(!Object.hasOwn(NETWORKS,next)||next===network)return
    setDialog({type:'switch',next})
  },[network])
  useLayoutEffect(()=>registerNetworkSwitch?.(changeNetwork),[changeNetwork,registerNetworkSwitch])
  function patch(changes) {
    storageJob.current=null
    load.current?.finish();load.current=null
    setScope(prev=>({...prev,project:{...prev.project,...changes},dirty:true}))
    notify('')
  }
  async function save(separate=false) {
    if(storageJob.current)return false
    const job=Symbol()
    storageJob.current=job
    const current=()=>storageJob.current===job
    try{
      const id=separate?freshId():scope.id
      const value=await saveDraftSafely(localStorage,network,id,project,separate?null:scope.stored,{current})
      if(!current())return false
      setScope({id,project,stored:value,dirty:false})
      setRows(drafts(network))
      notify('Saved in this browser under '+NETWORKS[network]+'.')
      return true
    }catch(error){
      if(current()){
        fail(error instanceof DOMException?fallback:error.message)
        if(dialog?.type==='replace')close()
      }
      return false
    }finally{if(current())storageJob.current=null}
  }
  function openProject(value) {
    invalidate()
    setScope(value)
    close()
    notify(value.stored?'Opened a local draft.':'New draft. No deployment or wallet is attached.')
    navigate('/build')
  }
  function replace(value) {
    if(dirty) setDialog({type:'replace',value})
    else openProject(value)
  }
  function restore(id) {
    try{
      const item=loadDraft(localStorage,network,id)
      replace({project:item.project,id,stored:item.checksum,dirty:false})
    }catch(error){fail(error instanceof DOMException?fallback:error.message)}
  }
  function exportProject(){
    try{download()}catch(error){fail(error.message)}
  }
  async function importProject(event) {
    const file=event.target.files?.[0]
    event.target.value=''
    if(!file)return
    load.current?.finish()
    load.current=null
    let ticket
    try {
      if(file.size===0 || file.size>EDITABLE_LIMIT)throw Error('Open a nonempty editable project of up to 512 KiB.')
      ticket=environment.beginLocal('import')
      load.current=ticket
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
      if(load.current!==ticket||!ticket.current())return
      const copy=readEditable(text)
      notify('')
      setDialog({type:'import',copy})
    }catch(error){
      if(!ticket||(load.current===ticket&&ticket.current()))fail(error instanceof DOMException||error instanceof TypeError?
        'The file could not be read. Select a UTF-8 editable project.':error.message)
    }finally{
      if(load.current===ticket)load.current=null
      ticket?.finish()
    }
  }
  function transfer(){
    try{
      const gate=environment.decision(dialog.type)
      if(!gate.allowed)throw Error(gate.reason)
      const copy=readEditable(dialog.copy.text)
      if(dialog.type==='import') {
        replace({project:copy.project,id:freshId(),dirty:true,stored:null})
        return
      }
      if(copy.checksum!==reviewSource(project).checksum)throw Error('The project changed. Review it again before exporting.')
      downloadText(copy.text,projectFilename(copy.project.name))
      notify('Editable project prepared for download.')
      close()
    }catch(error){fail(error.message);close()}
  }
  function record(tool,result,detail,digest) {
    setEvents(prev=>[{at:new Date().toISOString(),tool,summary:result+' · '+detail,digest},...prev].slice(0,60))
  }
  async function reset(){
    if(storageJob.current)return
    const job=Symbol()
    storageJob.current=job
    const current=()=>storageJob.current===job
    try{
      await resetDraftsSafely(localStorage,network,{current})
      if(!current())return
      invalidate()
      setScope(initial());setEvents([]);setRows(drafts(network))
      remember(network,null)
      // invalidate() retired the storage ticket. Close the confirmed dialog
      // here so the error/abort cleanup cannot keep the whole page inert.
      close()
      notify('Cleared local drafts and results for '+NETWORKS[network]+'.')
    }catch(error){
      if(current())fail(error instanceof DOMException?'Could not clear this workspace. Check browser storage and retry.':error.message)
    }finally{if(current()){storageJob.current=null;close()}}
  }
  const access=<div className="wk-row">
    <button className="wk-primary" onClick={()=>replace(initial())}>New project</button>
    <button onClick={()=>input.current.click()}>Open project</button>
    {route!=='/'&&<a className="wk-link" href="/features">Browse test features</a>}
  </div>
  const tools=<div className="wk-row">
    <button className="wk-primary" onClick={()=>save()}>Save</button>
    <button onClick={exportProject}>Export editable project</button>
    <button onClick={()=>input.current.click()}>Import as new draft</button>
  </div>
  const profile=<Profile network={network} environment={environment} change={changeNetwork}/>
  const status=<div className="wk-status">{issue?<p role="alert">{issue}</p>:notice&&<p role="status">{notice}</p>}</div>
  const saved=<Saved {...{rows,scope}} open={restore} limit={route==='/'}/>
  return <>
    <input hidden ref={input} type="file" accept=".json,application/json" aria-label="Editable project file" onChange={importProject}/>
    <div className="wk">
      {route==='/'&&<>
        <div className="wk-home">
          <div className="wk-welcome">
            <div className="wk-stack">
              <h1>Test a <span>covenant</span></h1>
              <p className="wk-intro">Write the rules, design the page and check each outcome with sample data.</p>
              {access}
              {status}
            </div>
            <div className="wk-stack wk-search">
              <Catalog compact/>
              <a className="wk-link" href="/features">Browse test features</a>
            </div>
          </div>
          <div className="wk-home-row">
            {saved}
            <section className="wk-stack wk-scope">
              <h2>{NETWORKS[network]}</h2>
              {network==='local'?<p>Work in this browser without a wallet or node. Export a copy to use your project on another device.</p>:<>
                <p>{environment.status?.profiles.find(p=>p.id===network)?.reason||environment.decision('node-read').reason}</p>
                <div className="wk-row">
                  <button onClick={()=>changeNetwork('local')}>Return to local simulation</button>
                  <a href="/status">Check requirements</a>
                </div>
              </>}
            </section>
          </div>
          <nav className="wk-links" aria-label="Project tools">
            <a href="/lab">Inspect public data</a><a href="/activity">Review test outputs</a>
            <a href="/recover">Export or recover</a><a href="/status">Service status</a>
          </nav>
          <p className="wk-privacy">Drafts stay in this browser, separate for each environment. Public network transactions disclose addresses and contract data.</p>
        </div>
      </>}
      {route==='/features'&&<>
        <header><h1>Test features</h1><p className="wk-intro">Open a tool to try it locally or review the requirements for a test network.</p></header>
        <Catalog/>
      </>}
      {onEditor&&<>
        <div className="wk-stack">
          <div className="wk-line">
            <h1>{editorTitles[route]}</h1>
            <div className="wk-links"><a href="/build" aria-current={route==='/build'?'page':undefined}>Rules</a>
              <a href="/design" aria-current={route==='/design'?'page':undefined}>Design</a>
              <a href="/studio" aria-current={route==='/studio'?'page':undefined}>Source</a>
            </div>
          </div>
          <div className="wk-line wk-project">
            <label>Project name<input value={project.name} maxLength="80" onChange={e=>patch({name:e.target.value})} data-testid="test-project-name"/></label>
            <div className="wk-actions">{tools}<span>{dirty?'Unsaved edits':scope.stored?'Saved in this browser':'New draft'} · {NETWORKS[network]}</span></div>
          </div>
          {status}
          {issue&&<button onClick={()=>save(true)}>Save a separate copy</button>}
        </div>
        {route==='/build'?<Rules key={scope.id} {...{project,patch,environment,artifact,setArtifact,record}}/>
          :<Interface key={scope.id} design={route==='/design'} {...{project,patch}}/>}
      </>}
      {route==='/explore'&&<>
        <header><h1>Explore test projects</h1><p className="wk-intro">Only projects saved under {NETWORKS[network]} appear here. Network discovery needs a verified test index.</p></header>
        {status}{saved}{access}
      </>}
      {route==='/activity'&&<>
        <header><h1>Test activity</h1><p className="wk-intro">{NETWORKS[network]} · Local checks only</p></header>
        <ActivityLog {...{events,environment,network}}/>
        <Review key={scope.id+"-claim"} recovery={false} {...{environment,record}}/>
      </>}
      {route==='/recover'&&<>
        <header><h1>Recover a project</h1>
          <p className="wk-intro">Open an editable file as a fresh draft. Keep recovery packages with the original network.</p>
        </header>
        <section className="wk-stack"><h2>{project.name||'Untitled project'}</h2><div className="wk-actions">{tools}</div>{status}</section>
        {saved}
        <Review key={scope.id+"-recovery"} recovery {...{environment,record}}/>
        <section className="wk-stack">
          <h2>Clear local data</h2>
          <p>This clears drafts and local checks for {NETWORKS[network]} in this browser. Export any work you need first.</p>
          <div><button onClick={()=>setDialog({type:'reset'})}>Clear this workspace</button></div>
        </section>
      </>}
      {route==='/status'&&<>
        <h1>Test environment status</h1>
        {profile}{status}<Diagnostics {...{environment,network,addressShared}}/>
      </>}
    </div>
    {route==='/lab'&&<Lab hostedTools={hostedTools} guides={hostedGuides} {...{routeFragment,network,environment,navigate,theme}}/>}
    {dialog?.type==='switch'&&<Confirm title={'Select '+NETWORKS[dialog.next]+'?'} close={close}>
      <p>Edits for {NETWORKS[network]} stay in this tab. The selected workspace has separate drafts and results. Switching opens no connection.</p>
      <p>Public network use would disclose contract data. No wallet session or transaction can follow this switch.</p>
      <div className="tc-dialog-actions">
        <button onClick={close}>Cancel</button>
        <button onClick={()=>{remember(network,{scope,events});invalidate();selectNetwork(dialog.next)}}>Switch environment</button>
      </div>
    </Confirm>}
    {dialog?.type==='reset'&&<Confirm title={'Clear '+NETWORKS[network]+'?'} close={close}>
      <p>Remove {rows.items.length+rows.damaged.length} saved drafts, the open project and this session’s results. This cannot be undone. Other environments are unchanged.</p>
      <div className="tc-dialog-actions"><button onClick={close}>Cancel</button><button onClick={exportProject}>Export first</button>
        <button onClick={reset}>Clear drafts and results</button></div>
    </Confirm>}
    {dialog?.type==='replace'&&<Confirm title="Keep your current edits?" close={close}>
      <p>Save a copy of {project.name||'the current draft'} before opening another project.</p>
      <div className="tc-dialog-actions"><button onClick={close}>Cancel</button>
        <button onClick={async()=>{if(await save(true))openProject(dialog.value)}}>Save and open</button>
        <button onClick={()=>openProject(dialog.value)}>Discard unsaved edits</button>
      </div>
    </Confirm>}
    {['export','import'].includes(dialog?.type)&&<Transfer {...{network,close}} copy={dialog.copy} importing={dialog.type==='import'} complete={transfer}/>}
  </>
}
