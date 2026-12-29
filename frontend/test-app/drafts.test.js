import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankSource } from '../src/lib/editableSource.js'
import { listDrafts, loadDraft, resetDraftsSafely, saveDraft, saveDraftSafely } from './drafts.js'

const id = '1'.repeat(32)
const otherId = '2'.repeat(32)
const local = 'local'
const project = name => blankSource(name)
afterEach(() => vi.unstubAllGlobals())

function memory() {
  const values = new Map()
  return {
    get length() { return values.size },
    key: i => [...values.keys()][i] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)),
  }
}

// Reserve the name now and deliver the lock asynchronously, just as a
// browser can change tabs or scope between requesting and receiving it.
function manager() {
  const held = new Set()
  return {
    request: vi.fn(async (name, options, apply) => {
      expect(options).toMatchObject({ mode: 'exclusive', ifAvailable: true })
      const free = !held.has(name)
      if (free) held.add(name)
      await Promise.resolve()
      try {
        return await apply(free ? { name, mode: 'exclusive' } : null)
      } finally { if (free) held.delete(name) }
    }),
  }
}

describe('draft coordination across tabs', () => {
  it('refuses another writer between comparison and write and rejects a later stale retry', async () => {
    const db = memory(), locks = manager()
    vi.stubGlobal('navigator', { locks })
    const previous = await saveDraftSafely(db, local, id, project('Initial'), null)
    const put = db.setItem.getMockImplementation()
    let contender
    db.setItem.mockImplementationOnce((key, value) => {
      contender = saveDraftSafely(db, local, id, project('Other edit'), previous)
      put(key, value)
    })
    const next = await saveDraftSafely(db, local, id, project('First edit'), previous)
    await expect(contender).rejects.toThrow(/another tab/i)
    await expect(saveDraftSafely(db, local, id, project('Other edit'), previous)).rejects.toThrow(/both/)
    expect(loadDraft(db, local, id)).toMatchObject({ checksum: next, project: { name: 'First edit' } })
    expect(db.setItem).toHaveBeenCalledTimes(2)
    expect(locks.request).toHaveBeenCalledTimes(4)
  })

  it('keeps save and reset under the same lock while letting a different profile proceed', async () => {
    const db = memory(), locks = manager()
    const previous = saveDraft(db, local, id, project('Initial'))
    const save = saveDraftSafely(db, local, id, project('Commit'), previous, { locks })
    const clear = resetDraftsSafely(db, local, { locks })
    const other = saveDraftSafely(db, 'testnet-14', id, project('Other profile'), null, { locks })
    const outcomes = await Promise.allSettled([save, clear, other])
    expect(outcomes.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(outcomes[1].reason.message).toMatch(/another tab/i)
    expect(db.removeItem).not.toHaveBeenCalled()
    const [reset, overlap] = await Promise.allSettled([
      resetDraftsSafely(db, local, { locks }),
      saveDraftSafely(db, local, otherId, project('Fresh copy'), null, { locks }),
    ])
    expect(reset).toEqual({ status: 'fulfilled', value: undefined })
    expect(overlap.status).toBe('rejected')
    expect(listDrafts(db, local).items).toHaveLength(0)
    expect(loadDraft(db, 'testnet-14', id).project.name).toBe('Other profile')
  })

  it('compares the latest checksum in the critical section', async () => {
    const db = memory(), locks = manager()
    const original = saveDraft(db, local, id, project('Original'))
    const late = saveDraftSafely(db, local, id, project('Late'), original, { locks })
    // An older tab finishing its last uncoordinated write before acquisition.
    const committed = saveDraft(db, local, id, project('Newer'), original)
    await expect(late).rejects.toThrow(/both/)
    expect(loadDraft(db, local, id).checksum).toBe(committed)
  })

  it('does not apply pending operations to a changed selection', async () => {
    const db = memory(), locks = manager()
    const original = saveDraft(db, local, id, project('Original'))
    for (const action of ['save', 'reset']) {
      let active = true
      const options = { locks, current: () => active }
      const pending = action === 'save'
        ? saveDraftSafely(db, local, id, project('Late'), original, options)
        : resetDraftsSafely(db, local, options)
      active = false
      await expect(pending).rejects.toThrow(/changed/i)
    }
    await expect(resetDraftsSafely(db, local, { locks, current: async () => true })).rejects.toThrow(/changed/i)
    expect(db.removeItem).not.toHaveBeenCalled()
    expect(db.setItem).toHaveBeenCalledTimes(1)
    expect(loadDraft(db, local, id).checksum).toBe(original)
  })

  it.each([
    ['missing', null],
    ['disabled', { request: () => Promise.reject(new Error('Unavailable')) }],
    ['denied', { get request() { throw new Error('Unavailable') } }],
  ])('allows an explicit new copy only when Web Locks are %s', async (_, locks) => {
    const db = memory()
    const original = await saveDraftSafely(db, local, id, project('Initial'), null, { locks })
    await expect(saveDraftSafely(db, local, id, project('Edit'), original, { locks })).rejects.toThrow(/separate copy/i)
    await expect(resetDraftsSafely(db, local, { locks })).rejects.toThrow(/clear/i)
    await expect(saveDraftSafely(db, local, id, project('Initial'), null, { locks })).rejects.toThrow()
    await expect(saveDraftSafely(db, local, otherId, project('Edit'), null, { locks, current: () => false }))
      .rejects.toThrow(/changed/i)
    await saveDraftSafely(db, local, otherId, project('Edit'), null, { locks })
    expect(db.setItem).toHaveBeenCalledTimes(2)
    expect(db.removeItem).not.toHaveBeenCalled()
    expect(loadDraft(db, local, id).checksum).toBe(original)
    expect(loadDraft(db, local, otherId).project.name).toBe('Edit')
  })

  it('refuses an occupied id even for identical first-save content', async () => {
    const db = memory(), locks = manager()
    await saveDraftSafely(db, local, id, project('Original'), null, { locks })
    await expect(saveDraftSafely(db, local, id, project('Original'), null, { locks })).rejects.toThrow()
    expect(db.setItem).toHaveBeenCalledTimes(1)
  })

  it('never retries a write error outside the lock or coerces a different profile', async () => {
    const db = memory(), locks = manager()
    db.setItem.mockImplementationOnce(() => { throw Error('Storage full') })
    await expect(saveDraftSafely(db, local, id, project('First'), null, { locks })).rejects.toThrow('Storage full')
    expect(db.setItem).toHaveBeenCalledTimes(1)
    expect(db.length).toBe(0)
    saveDraft(db, local, id, project('Keep'))
    for (const network of ['mainnet', [local], null, 'constructor']) {
      await expect(resetDraftsSafely(db, network, { locks })).rejects.toThrow(/profile/)
      await expect(saveDraftSafely(db, network, otherId, project('Other'), null, { locks })).rejects.toThrow(/profile/)
    }
    expect(loadDraft(db, local, id).project.name).toBe('Keep')
  })
})
