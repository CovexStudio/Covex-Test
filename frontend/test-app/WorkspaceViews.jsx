import { useState } from 'react'
import { NETWORKS } from './environment.js'
import { catalog, availability, filterCatalog, version } from './catalog.js'
import { NETWORK_OPERATIONS } from './eligibility.js'
import { downloadText } from './drafts.js'

export function Catalog({compact=false}) {
  const [filters,setFilters]=useState({text:'',area:'',target:'',status:'',research:false})
  const change=id=>event=>setFilters({...filters,[id]:event.target.value})
  const filter=(id,label,options)=><label>{label}
    <select value={filters[id]} onChange={change(id)}>
      <option value="">All</option>
      {options.map(([key,name])=><option key={key} value={key}>{name}</option>)}
    </select>
  </label>
  const results=filterCatalog(filters)
  const show=compact && !filters.text ? [] : results
  const areas=[...new Set(catalog.map(row=>row.area))]
  return <section className="wk-stack" aria-label="Feature search">
    <div className="wk-filters" data-compact={compact}>
      <label>{compact?'Find a test feature':'Search'}<input type="search" value={filters.text} onChange={change('text')}/></label>
      {!compact&&<>
        {filter('status','Availability',availability.map(s=>[s,s]))}
        {filter('target','Environment',Object.entries(NETWORKS))}
        {filter('area','Area',areas.map(a=>[a,a]))}
      </>}
    </div>
    {!compact&&<div className="wk-line">
      <label className="wk-check"><input type="checkbox" checked={filters.research} onChange={e=>setFilters({...filters,research:e.target.checked})}/>Include research</label>
      <span role="status">{results.length} features</span>
    </div>}
    {!results.length&&<p>No results. {filters.research?'Try another term or remove a filter.':'The full catalog also has a research filter.'}</p>}
    {show.length>0&&<div className="wk-catalog">
      {show.map(item=><article key={item.id} data-feature={item.id}>
        <div>
          <a className="wk-destination" href={item.route}>{item.title}</a>
          <p>{item.purpose}</p>
          {!compact&&<details>
            <summary>Scope and evidence</summary>
            <dl className="wk-facts">
              <dt>Location</dt><dd>{item.targets.map(k=>NETWORKS[k]).join(', ')}</dd>
              <dt>Operation</dt><dd>{item.operation} · {item.rules}</dd>
              <dt>Data</dt><dd>{item.retention}</dd>
              <dt>Version</dt><dd>{item.version} · {item.owner}</dd>
              <dt>Local check</dt><dd>{item.checked||'No release check recorded'}</dd>
              <dt>Reproduce</dt><dd><code>{item.evidence}</code></dd>
            </dl>
          </details>}
        </div>
        <span className="wk-availability">{item.status}</span>
      </article>)}
    </div>}
  </section>
}

export function Profile({network,change,environment}) {
  const proposed=environment.status?.profiles.find(p=>p.id===network)
  return <section className="wk-stack" aria-label="Environment selector">
    <label>Environment
      <select value={network} onChange={e=>change(e.target.value)}>
        {Object.entries(NETWORKS).map(([id,title])=><option value={id} key={id}>{title}</option>)}
      </select>
    </label>
    <p>{network==='local'?'No wallet or node needed.':proposed?.reason||environment.decision('node-read').reason}</p>
    {network!=='local'&&<div className="wk-row">
      <button onClick={()=>change('local')}>Return to local simulation</button>
      <a href="/status">Check requirements</a>
    </div>}
  </section>
}

const labels = {
  'node-read':'Test node', 'wallet-review':'Wallet review', 'sign-test':'Approval',
  'broadcast-test':'Submission', 'claim-test':'Claim', 'recover-test':'Recovery',
  'asset-transfer':'Asset transfer', 'pay-test':'Funding', 'link-test':'Linked contracts',
  'guest-replay':'Program execution', 'proof-check':'Proof verification', 'settlement-review':'Settlement',
}
const names={ready:'Available',checking:'Checking',stale:'Needs a refresh',offline:'Offline',mismatch:'Release mismatch',suspended:'Paused'}
export function Diagnostics({environment,network,addressShared=false}) {
  const profile=environment.status?.profiles.find(p=>p.id===network)
  const [include,setInclude]=useState(false)
  const [done,setDone]=useState('')
  const report={format:'covex.test.diagnostic.v1',service:environment.service,profile:network,
    build:environment.revision,epoch:profile?.epoch??null,reset:profile?.reset??null,
    operations:Object.fromEntries(NETWORK_OPERATIONS.map(op=>[op,environment.decision(op).code]))}
  if(include)report.checkedAt=environment.checkedAt??null
  const text=JSON.stringify(report,null,2)
  function save() {
    try{downloadText(text,'Covex-test-status.json');setDone('Report prepared for download.')}
    catch{setDone('Download unavailable. Copy the report shown here.')}
  }
  return <div className="wk-stack">
    <section className="wk-stack">
      <div className="wk-line"><h2>Service and network</h2><button onClick={environment.refresh}>Refresh status</button></div>
      <dl className="wk-facts">
        <dt>Status service</dt><dd role="status">{names[environment.service]||'Unavailable'}</dd>
        <dt>Release</dt><dd><code className="wk-revision">{environment.revision}</code></dd>
        <dt>Selected environment</dt><dd>{NETWORKS[network]}</dd>
        <dt>Node</dt><dd>{network==='local'?'No node required':'No verified endpoint'}</dd>
        <dt>Wallet</dt><dd>{addressShared?'Address shared in this tab':'No connected account'}</dd>
        <dt>Reset history</dt><dd>{profile?profile.reset==='pending'?'Reset pending. Export your work. Earlier records stay bound to the old instance.'
          :profile.reset==='completed'?'Instance changed. Earlier records are historical. Reconcile any unfinished work before starting over.'
            :'No reset reported for this profile.':'Awaiting a matching service report.'}</dd>
        <dt>Last check</dt><dd>{environment.checkedAt?new Date(environment.checkedAt*1000).toISOString():'No verified response'}</dd>
      </dl>
      <p>The status service can respond while a node or wallet is unavailable. No public project or payment can be created here.</p>
      <details>
        <summary>Why network actions are unavailable</summary>
        <dl className="wk-facts">{NETWORK_OPERATIONS.map(op=><div key={op}>
          <dt>{labels[op]}</dt><dd>{environment.decision(op).reason}</dd>
        </div>)}</dl>
      </details>
      <details>
        <summary>Reviewed references</summary>
        <p>Source inventory <code>{version}</code>. The first test profile supports local tools. Production and staging stay separate.</p>
        <p>Activation and implementation notes are maintained in <code>docs/evolving-with-kaspa.md</code>, <code>docs/protocol-lab.md</code> and <code>scripts/test-lab-service/manifest.json</code>.</p>
      </details>
    </section>
    <section className="wk-stack" id="diagnostics">
      <h2>Diagnostic report</h2>
      <p>Review exactly what will be downloaded. No source, identities or transaction details are included.</p>
      <label className="wk-check"><input type="checkbox" checked={include} onChange={e=>{setInclude(e.target.checked);setDone('')}}/>Include last check time</label>
      <pre className="wk-output">{text}</pre>
      <div className="wk-row"><button onClick={save}>Download report</button><span role="status">{done}</span></div>
    </section>
  </div>
}

export function ActivityLog({events,environment,network}) {
  const [references,setReferences]=useState(false)
  const [info,setInfo]=useState('')
  const text=JSON.stringify({format:'covex.test.local-history.v1',build:environment.revision,
    network,context:environment.decision('edit').instanceId,mode:'local',events:events.map(({at,tool,summary,digest})=>
      ({at,tool,summary,...(references&&digest?{script:digest}:{})}))},null,2)
  return <section className="wk-stack">
    <h2>Local results</h2>
    {!events.length?<p>No checks have run in this session. <a href="/build">Open Build</a> to try a rule.</p>:<>
      <div className="wk-history">{events.map((event,i)=><div key={event.at+i}>
        <strong>{event.tool}</strong><span>{event.summary}</span><time dateTime={event.at}>{event.at.replace('T',' ').slice(0,19)} UTC</time>
      </div>)}</div>
      <details>
        <summary>Review and export results</summary>
        <label className="wk-check"><input type="checkbox" checked={references} onChange={e=>setReferences(e.target.checked)}/>Include script checksums</label>
        <pre className="wk-output">{text}</pre>
        <button onClick={()=>{
          try{downloadText(text,'Covex-local-checks.json');setInfo('Results prepared for download.')}
          catch{setInfo('Download unavailable. Copy the report above.')}
        }}>Export results</button><p role="status">{info}</p>
      </details>
    </>}
    <p>These are local observations. No transaction was submitted. A test network receipt would require independent node confirmation.</p>
  </section>
}
