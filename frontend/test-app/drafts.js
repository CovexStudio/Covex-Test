import { readEditable, reviewSource } from '../src/lib/editableSource.js'
import { NETWORKS } from './environment.js'
const check=(value,message)=>{if(!value)throw Error(message)}
const isId=value=>typeof value==='string' && /^[a-f0-9]{32}$/.test(value)
const prefix = network => {
  check(typeof network==='string' && Object.hasOwn(NETWORKS,network),'Choose a known test profile.')
  return 'covex.test.v1.editor-'+network+'.source.'
}
const keyFor=(network,id)=>{
  check(isId(id),'Invalid draft identifier.')
  return prefix(network)+id
}
export function freshId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
}
export function loadDraft(storage,network,id) {
  const raw=storage.getItem(keyFor(network,id))
  check(raw,'The draft is missing from this browser. You can import an exported copy.')
  const record=JSON.parse(raw)
  check(record?.id===id && record.scope==='editor-'+network && Number.isSafeInteger(record.savedAt) &&
    record.savedAt>0 && record.savedAt<=8640000000000000 && typeof record.packet==='string',
  'This draft belongs to another workspace or is incomplete.')
  return {id,savedAt:record.savedAt,...readEditable(record.packet)}
}
export function saveDraft(storage,network,id,project,previous=null) {
  const key=keyFor(network,id)
  const packet=reviewSource(project)
  const current=storage.getItem(key)
  if (current!==null) {
    check(previous && loadDraft(storage,network,id).checksum===previous,
      'A different copy was saved. Save this project as a new draft to keep both.')
  } else check(previous===null,'This draft was removed in another tab. Save a separate copy to continue.')
  const record=JSON.stringify({id,scope:'editor-'+network,savedAt:Date.now(),packet:packet.text})
  storage.setItem(key,record)
  check(storage.getItem(key)===record,'The browser could not confirm the save. Export a copy before leaving.')
  return packet.checksum
}
function keys(storage,network) {
  const starts=prefix(network)
  const ids=[]
  for(let i=0;i<storage.length;i++) {
    const key=storage.key(i)
    if(key?.startsWith(starts) && isId(key.slice(starts.length)))ids.push(key.slice(starts.length))
  }
  return ids
}
export function listDrafts(storage,network) {
  const items=[], damaged=[]
  for(const id of keys(storage,network)) {
    try {
      const row=loadDraft(storage,network,id)
      items.push({id,name:row.project.name,language:row.project.program.language,
        savedAt:row.savedAt,checksum:row.checksum})
    }catch{damaged.push(id)}
  }
  return {items:items.sort((a,b)=>b.savedAt-a.savedAt||a.id.localeCompare(b.id)),damaged}
}
export function resetDrafts(storage,network) {
  for(const id of keys(storage,network))storage.removeItem(keyFor(network,id))
  check(keys(storage,network).length===0,'Some drafts could not be removed. Close any other open copies and retry.')
}

// All cooperating tabs use one lock per profile, including when clearing
// multiple drafts. Keep the final comparison and write synchronous inside it.
async function coordinate(network,{current,locks},action,unavailable) {
  const name=prefix(network)
  const apply=()=>{
    check(current===undefined || (typeof current==='function' && current()===true),
      'The selected project or environment changed. Check the current draft and try again.')
    return action()
  }
  let entered=false
  try {
    const manager=locks===undefined?globalThis.navigator?.locks:locks
    if(typeof manager?.request==='function') {
      const result=await manager.request(name,{mode:'exclusive',ifAvailable:true},lock=>{
        entered=true
        check(lock?.name===name && lock.mode==='exclusive',
          'Another tab is saving or clearing this workspace. Check the latest drafts and try again.')
        return apply()
      })
      if(entered)return result
    }
  } catch(error) {
    // Never retry a busy lock, stale selection or failed storage operation.
    if(entered)throw error
  }
  // Private or restricted contexts can deny the API even if present.
  // Only a first save to an unused, independently generated id may proceed.
  check(!unavailable,unavailable)
  return apply()
}

export function saveDraftSafely(storage,network,id,project,previous=null,options={}) {
  return coordinate(network,options,()=>saveDraft(storage,network,id,project,previous),
    previous===null?null:'This browser cannot coordinate edits across tabs. Save a separate copy to keep both versions.')
}

export function resetDraftsSafely(storage,network,options={}) {
  return coordinate(network,options,()=>resetDrafts(storage,network),
    'This browser cannot coordinate tabs to clear saved drafts. Export your edits and allow Web Locks before retrying.')
}
export function downloadText(text,name) {
  const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}))
  try{
    const a=document.createElement('a')
    a.download=name
    a.href=url
    a.rel='noopener'
    document.body.append(a)
    try { a.click() } finally { a.remove() }
    return true
  }finally{setTimeout(()=>URL.revokeObjectURL(url),2000)}
}
export function projectFilename(name) {
  return (name.replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,66).replace(/^-+|-+$/g,'')||'Covex')+'.editable.json'
}

// Studio stores the stylesheet and JavaScript separately. Recognize only
// the canonical wrapper. Leave every other document intact for inspection.
export function previewSource(project) {
  const original=project.files['index.html'].text
  const wrapper=/^\s*<!doctype html>\s*<html lang="en">\s*<head>\s*<meta charset="utf-8">\s*<meta name="viewport" content="width=device-width, initial-scale=1">\s*<link rel="stylesheet" href="style\.css">\s*<\/head>\s*<body>([\s\S]*?)<script src="app\.js"><\/script>\s*<\/body>\s*<\/html>\s*$/i
  const matched=original.match(wrapper)
  return {html:matched?matched[1]:original,css:project.files['style.css'].text,js:project.files['app.js'].text,
    wrapped:Boolean(matched)}
}
