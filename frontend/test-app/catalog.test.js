import { expect, it, describe } from 'vitest'
import { catalog, availability, filterCatalog } from './catalog.js'
import { hostedTools as tools } from './lab/extra/hostedTools.js'
import { parseRoute, ROUTES, NETWORKS } from './environment.js'
import { evaluateOperation, LOCAL_OPERATIONS, NETWORK_OPERATIONS } from './eligibility.js'
import { blankSource } from '../src/lib/editableSource.js'
import { freshId, saveDraft, loadDraft, listDrafts, resetDrafts, previewSource } from './drafts.js'

describe('catalog coverage and enforcement',()=>{
  it('covers every tool, workspace and permission once per identifier',()=>{
    const set=new Set(catalog.map(t=>t.id))
    expect(set.size).toBe(catalog.length)
    for(const key of tools.map(t=>t.key))expect(set.has('lab.'+key)).toBe(true)
    const paths=new Set(['/','/features'])
    const operations=new Set()
    for(const item of catalog) {
      expect(item.route).toMatch(/^\/[a-z]+(#[a-z-]+)?$/)
      expect(item.targets.length).toBeGreaterThan(0)
      expect(availability).toContain(item.status)
      for(const field of ['title','owner','purpose','operation','version','requirements','rules','retention','evidence']) {
        expect(item[field]).toBeTruthy()
      }
      for(const target of item.targets) expect(Object.hasOwn(NETWORKS,target)).toBe(true)
      if(item.status==='Ready locally') expect(LOCAL_OPERATIONS).toContain(item.operation)
      if(NETWORK_OPERATIONS.includes(item.operation)) {
        expect(item.checked).toBeNull()
        for(const target of item.targets)expect(evaluateOperation({network:target,operation:item.operation,environment:{service:'offline'}}).allowed).toBe(false)
      }
      paths.add(parseRoute(item.route).route)
      operations.add(item.operation)
    }
    expect([...paths].sort()).toEqual(Object.keys(ROUTES).sort())
    expect([...operations].sort()).toEqual([...LOCAL_OPERATIONS,...NETWORK_OPERATIONS].sort())
  })
  it('lists local tools first, applies combined filters and explicitly reveals research',()=>{
    expect(filterCatalog({text:'vProg'}).some(row=>row.experimental)).toBe(false)
    expect(filterCatalog({text:'vProg',research:true}).some(row=>row.experimental)).toBe(true)
    expect(filterCatalog({area:'Build',text:'script',target:'local',status:'Ready locally'}).map(r=>r.id)).toContain('build.assemble')
    const rows=filterCatalog()
    expect(rows.slice(rows.findIndex(r=>r.status!=='Ready locally')).every(r=>r.status!=='Ready locally')).toBe(true)
    expect(filterCatalog({status:'Ready on testnet',research:true})).toEqual([])
    expect(filterCatalog({area:'Wallet',target:'local'})).toEqual([])
  })
})
function memory() {
  const db=new Map()
  return {get length(){return db.size},key(i){return [...db.keys()][i]},setItem(k,v){db.set(k,v)},getItem(k){return db.get(k)??null},removeItem(k){db.delete(k)}}
}
describe('separate draft stores',()=>{
  it('does not migrate drafts, overwrite another tab or reset unrelated records',()=>{
    const db=memory()
    const id=freshId()
    db.setItem('covex:studio','original')
    db.setItem('covex.test.v1.theme','light')
    const saved=saveDraft(db,'local',id,blankSource('A'))
    expect(()=>loadDraft(db,'testnet-14',id)).toThrow()
    saveDraft(db,'testnet-14',id,blankSource('B'))
    expect(listDrafts(db,'local').items).toHaveLength(1)
    expect(loadDraft(db,'local',id).project.name).toBe('A')
    expect(()=>saveDraft(db,'local',id,blankSource('C'))).toThrow(/both/)
    saveDraft(db,'local',id,blankSource('C'),saved)
    expect(()=>saveDraft(db,'local',id,blankSource('D'),saved)).toThrow(/both/)
    resetDrafts(db,'local')
    expect(loadDraft(db,'testnet-14',id).project.name).toBe('B')
    expect(()=>saveDraft(db,'local',id,blankSource('C'),saved)).toThrow(/another tab/)
    expect(db.getItem('covex:studio')).toBe('original')
    expect(db.getItem('covex.test.v1.theme')).toBe('light')
    expect(()=>resetDrafts(db,'mainnet')).toThrow()
  })
  it('keeps damaged saves, rejects a copied record and never imports a session',()=>{
    const db=memory(), id=freshId()
    saveDraft(db,'testnet-10',id,blankSource())
    const stored=db.key(0)
    db.setItem(stored.replace('testnet-10','simnet'),db.getItem(stored))
    expect(listDrafts(db,'simnet').damaged).toEqual([id])
    db.setItem(stored,'broken')
    expect(listDrafts(db,'testnet-10').damaged).toEqual([id])
    expect(db.length).toBe(2)
    expect(()=>loadDraft(db,'local','../asset')).toThrow()
  })
  it('recognizes the exact Studio wrapper and never rewrites the saved source',()=>{
    const project=blankSource()
    const standard='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="style.css"></head><body><h1>Review</h1><script src="app.js"></script></body></html>'
    project.files['index.html'].text=standard
    expect(previewSource(project)).toMatchObject({wrapped:true,html:'<h1>Review</h1>'})
    expect(project.files['index.html'].text).toBe(standard)
    project.files['index.html'].text=standard.replace('app.js','other.js')
    expect(previewSource(project).wrapped).toBe(false)
  })
})
