// Parse source ranges only. No DOM, HTML injection, CSSOM, or execution of
// authored scripts. A selection belongs to one immutable source snapshot.
import { parser } from '@lezer/html'

const selections = new WeakMap()
const allowed = new Set(('article main header footer section nav aside div span p strong em small b i br hr pre code ' +
  'blockquote figure figcaption h1 h2 h3 h4 h5 h6 time button output label table caption thead tbody tfoot tr ' +
  'th td dl dt dd ul ol li details summary mark').split(' '))
const idRefs = new Set(('aria-labelledby aria-describedby aria-owns aria-details aria-controls ' +
  'aria-errormessage aria-flowto aria-activedescendant for headers list form').split(' '))
const simpleAttributes = new Set('id class style role title lang dir disabled open'.split(' '))
const invalid = 'Finish the HTML in the source editor before arranging elements.'
const stale = 'The source changed. Select the element again.'
const sourceOnly = 'Edit this value in HTML to keep custom formatting intact.'
const maximum = 'Visual editing uses the preview limit of 32,768 HTML characters, 512 nodes and 24 levels.'
const units = (value, min, max) => /^(?:0|[1-9]\d{0,2})px$/.test(value) &&
  Number(value.slice(0, -2)) >= min && Number(value.slice(0, -2)) <= max
const fields = {
  color: value => /^#[0-9a-f]{6}$/i.test(value),
  'font-size': value => units(value, 10, 128),
  'font-weight': value => /^[1-9]00$/.test(value),
  'text-align': value => ['start', 'center', 'end', 'left', 'right'].includes(value),
  padding: value => units(value, 0, 256),
  'margin-block': value => units(value, 0, 256),
}
function insist(ok, message = invalid) {
  if (!ok) throw Error(message)
}

function clean(value, max) {
  insist(typeof value === 'string' && value.length <= max && !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value),
    'Keep text within the field limit and use valid characters.')
}

function decoded(value) {
  const names = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:'\u00a0' }
  let exact = true
  const result = value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*)(;?)/gi, (whole, name, end) => {
    if (end && Object.hasOwn(names, name)) return names[name]
    if (end && name[0] === '#') {
      const n = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      if (n >= 32 && n <= 0x10ffff && !(n >= 0x7f && n < 0xa0) && !(n >= 0xd800 && n <= 0xdfff)) {
        return String.fromCodePoint(n)
      }
    }
    exact = false
    return whole
  })
  return exact ? result : null
}

const encode = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
const attrText = value => encode(value).replaceAll('"','&quot;').replaceAll("'",'&#39;')

function attributes(open, text) {
  const attrs = new Map()
  for (const attr of open.getChildren('Attribute')) {
    const name = text(attr.getChild('AttributeName')).toLowerCase()
    insist(!attrs.has(name))
    const value = attr.getChild('AttributeValue') || attr.getChild('UnquotedAttributeValue')
    const literal = value ? text(value) : ''
    const quote = value?.name === 'AttributeValue' ? literal[0] : ''
    const raw = quote ? literal.slice(1, -1) : literal
    attrs.set(name, { from: attr.from, to: attr.to, value, quote, raw, text: decoded(raw) })
  }
  return attrs
}

// Preserve complex declarations verbatim. Editing only simple declarations
// avoids splitting quoted semicolons, functions, variables and !important.
function declarations(raw) {
  if (/[^a-z\d.,#:;%\s-]/i.test(raw)) return null
  const entries = new Map()
  let at = 0
  for (const piece of raw.split(';')) {
    if (piece.trim()) {
      const match = piece.match(/^\s*([a-z][a-z-]*)\s*:\s*([^:;]+?)\s*$/i)
      if (!match || !match[2].trim()) return null
      const name = match[1].toLowerCase()
      if (entries.has(name)) return null
      const start = at + piece.indexOf(match[2], piece.indexOf(':') + 1)
      entries.set(name, { from: at, to: Math.min(raw.length, at + piece.length + 1),
        start, end: start + match[2].length, value: match[2] })
    }
    at += piece.length + 1
  }
  return entries
}

function styleFields(entries) {
  if (!entries) return null
  const styles = {}
  for (const [name, { value }] of entries) {
    if (Object.hasOwn(fields, name)) styles[name] = value
  }
  return Object.freeze(styles)
}

function safeAttrs(tag, attrs) {
  for (const [name, value] of attrs) {
    if (value.raw.length > 1024 || (name === 'id' && !/^[a-z][\w-]{0,63}$/i.test(value.raw))) return false
    if (name === 'aria-hidden' && value.text !== 'false') return false
    if (name === 'style') {
      if (value.text === null || /\\|\/\*|@|(?:url|src|image-set|image|paint|expression)\s*\(|(?:animation|transition)\s*:/i.test(value.text)) return false
      if (/(?:^|;)\s*(?:display\s*:\s*none|(?:content-)?visibility\s*:\s*(?:hidden|collapse))\b/i.test(value.text)) return false
    }
    if (name === 'type' && tag === 'button' && value.text === 'button') continue
    if (!simpleAttributes.has(name) && !/^(?:aria|data)-[a-z][a-z0-9-]{0,47}$/.test(name)) return false
  }
  return true
}

// Do not offer source movements that could refer to a different parent after
// HTML's automatic paragraph closure, table foster parenting or button repair.
const closeParagraph = new Set(('article main header footer section nav aside div p hr pre blockquote ' +
  'figure figcaption h1 h2 h3 h4 h5 h6 table dl dt dd ul ol li details').split(' '))
const tableChildren = { table:['caption','thead','tbody','tfoot','tr'], thead:['tr'], tbody:['tr'], tfoot:['tr'], tr:['th','td'] }
function exactParent(tag, parents) {
  const outer = parents.at(-1)
  if (tag === 'html') insist(!outer)
  if (tag === 'body' || tag === 'head') insist(!outer || outer === 'html')
  if (tag === 'button') insist(!parents.includes(tag))
  if (closeParagraph.has(tag)) insist(!parents.includes('p'))
  if (Object.hasOwn(tableChildren, outer)) insist(tableChildren[outer].includes(tag))
  if (['caption','thead','tbody','tfoot'].includes(tag)) insist(outer === 'table')
  if (tag === 'tr') insist(['table','thead','tbody','tfoot'].includes(outer))
  if (tag === 'th' || tag === 'td') insist(outer === 'tr')
}

function sourceIndex(files) {
  const html = files['index.html'].text
  insist(html.length <= 32768, maximum)
  clean(html, 32768)
  const tree = parser.parse(html)
  tree.iterate({ enter(node) { insist(!node.type.isError) } })
  const text = node => html.slice(node.from, node.to)
  const all = []
  const ids = new Set()
  let count = 0

  function visit(parent, depth, authorized, parents) {
    const siblings = []
    let writing = false
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (['Text', 'EntityReference', 'CharacterReference'].includes(node.name)) {
        if (Object.hasOwn(tableChildren, parents.at(-1))) insist(!text(node).trim())
        if (!writing) insist(++count <= 512, maximum)
        writing = true
        continue
      }
      writing = false
      if (node.name === 'Comment') insist(++count <= 512, maximum)
      if (node.name !== 'Element') continue
      insist(depth < 24 && ++count <= 512, maximum)
      const open = node.firstChild
      const tag = text(open.getChild('TagName')).toLowerCase()
      insist(!['plaintext', 'noscript', 'xmp', 'noembed', 'noframes'].includes(tag))
      exactParent(tag, parents)
      const close = node.getChild('CloseTag')
      const voidTag = open.name === 'SelfClosingTag'
      insist(voidTag || (close && text(close.getChild('TagName')).toLowerCase() === tag))
      if (allowed.has(tag)) insist(voidTag === (tag === 'hr' || tag === 'br'))
      const attrs = attributes(open, text)
      const id = attrs.get('id')
      if (id) {
        insist(id.text && !ids.has(id.text), 'Use a distinct ID for each element before arranging it.')
        ids.add(id.text)
      }
      const root = tag === 'html' || tag === 'body'
      const candidate = authorized && allowed.has(tag) && safeAttrs(tag, attrs)
      const record = { tag, from: node.from, to: node.to, attrs, siblings, position: siblings.length,
        insert: open.getChild('EndTag').from, depth, id: id?.text || '', open, close }
      siblings.push(record)
      all.push(record)
      const wrapper = root && !attrs.has('hidden') && !attrs.has('inert') && attrs.get('aria-hidden')?.text !== 'true'
      record.children = visit(node, root ? depth : depth + 1, authorized && (wrapper || candidate), [...parents, tag])
      record.selectable = candidate && record.children.every(child => child.selectable)
      if (!record.selectable) continue
      record.entries = declarations(attrs.get('style')?.raw ?? '')
      const body = close && html.slice(open.to, close.from)
      record.text = body != null && !body.includes('<') ? decoded(body) : null
    }
    return siblings
  }
  visit(tree.topNode, 0, true, [])
  const selectable = all.filter(node => node.selectable)
  const model = { files, html, css: files['style.css'].text, all, ids, selectable }
  const items = selectable.map(node => {
    const { from, to, tag, depth, id, attrs, siblings, position } = node
    const before = siblings[position - 1], after = siblings[position + 1]
    node.before = before?.selectable && /^\s*$/.test(html.slice(before.to, from)) ? before : null
    node.after = after?.selectable && /^\s*$/.test(html.slice(to, after.from)) ? after : null
    const item = Object.freeze({ from, to, tag, depth, id, text: node.text, line: html.slice(0, from).split(/\r\n?|\n/).length,
      title: attrs.has('title') ? attrs.get('title').text : '',
      label: attrs.has('aria-label') ? attrs.get('aria-label').text : '',
      className: attrs.get('class')?.text || '', styles: styleFields(node.entries),
      earlier: Boolean(node.before), later: Boolean(node.after) })
    selections.set(item, { node, model })
    return item
  })
  const restricted = all.some(node => !node.selectable && !['html','head','body'].includes(node.tag))
  return { items, restricted, reason: items.length || !html.trim() ? '' : 'Edit this markup directly in HTML.' }
}

export function inspectElements(files) {
  try {
    return sourceIndex(files)
  } catch (problem) {
    return { items: [], reason: problem instanceof TypeError ? invalid : problem.message }
  }
}

function applyRanges(source, patches, from = 0, to = source.length) {
  let result = ''
  let position = from
  for (const patch of patches.sort((a, b) => a.from - b.from || a.to - b.to)) {
    insist(patch.from >= position && patch.to <= to)
    result += source.slice(position, patch.from) + patch.value
    position = patch.to
  }
  return result + source.slice(position, to)
}

function setAttribute(node, key, value, patches) {
  clean(value, 1024)
  const attr = node.attrs.get(key)
  const escaped = attrText(value)
  if (attr && attr.text === value) return
  if (attr && !value) {
    patches.push({ from: attr.from, to: attr.to, value: '' })
  } else if (attr?.value) {
    const { from, to } = attr.value
    const quote = attr.quote || '"'
    patches.push({ from, to, value: quote + escaped + quote })
  } else if (attr) {
    patches.push({ from: attr.to, to: attr.to, value: '="' + escaped + '"' })
  } else if (value) {
    patches.push({ from: node.insert, to: node.insert, value: ' ' + key + '="' + escaped + '"' })
  }
}

function setStyles(node, changes, patches) {
  insist(node.entries && changes && typeof changes === 'object' && !Array.isArray(changes), sourceOnly)
  const raw = node.attrs.get('style')?.raw ?? ''
  const replace = []
  const add = []
  for (const [key, value] of Object.entries(changes)) {
    insist(Object.hasOwn(fields, key) && typeof value === 'string' && (value === '' || fields[key](value)),
      'Use a supported type or spacing value within the indicated range.')
    const entry = node.entries.get(key)
    if (entry && !value) replace.push({ from: entry.from, to: entry.to, value: '' })
    else if (entry) replace.push({ from: entry.start, to: entry.end, value })
    else if (value) add.push(key + ': ' + value + ';')
  }
  let result = applyRanges(raw, replace)
  if (add.length) {
    if (result.trim() && !result.trimEnd().endsWith(';')) result += ';'
    if (result && !/\s$/.test(result)) result += ' '
    result += add.join(' ')
  }
  setAttribute(node, 'style', result.trim() ? result : '', patches)
}

function revise(model, node, change) {
  const patches = []
  insist(Object.keys(change).every(k => ['op','text','title','label','styles'].includes(k)))
  if (Object.hasOwn(change, 'text')) {
    insist(node.text !== null, sourceOnly)
    clean(change.text, 32768)
    if (change.text !== node.text) patches.push({ from: node.open.to, to: node.close.from, value: encode(change.text) })
  }
  for (const [key, attr] of [['title','title'], ['label','aria-label']]) {
    if (!Object.hasOwn(change, key)) continue
    insist(node.attrs.get(attr)?.text !== null, sourceOnly)
    setAttribute(node, attr, change[key], patches)
  }
  if (Object.hasOwn(change, 'styles')) setStyles(node, change.styles, patches)
  return applyRanges(model.html, patches)
}

function reference(label, rename) {
  return label.replace(/\S+/g, id => rename.get(id) || id)
}
function clone(model, target, inside) {
  const patches = []
  const taken = new Set(model.ids)
  const rename = new Map()
  for (const { id } of inside) {
    if (!id) continue
    let n = 1, next
    do {
      const suffix = n === 1 ? '-copy' : '-copy-' + n
      next = id.slice(0, 64 - suffix.length) + suffix
      n++
    } while (taken.has(next))
    taken.add(next)
    rename.set(id, next)
  }
  // Recognize only the standard color-only stylesheet from Add element.
  // Never copy executable bindings or guess at arbitrary author selectors.
  const generated = new Map()
  const rule = /^#(element-[a-f\d]{1,8}) \{ color: (#[a-f\d]{6}); \}$/i
  const lines = model.css.split(/\r?\n/).filter(Boolean)
  if (lines.every(line => rule.test(line))) {
    for (const line of lines) {
      const [, key, color] = line.match(rule)
      generated.set(key, color)
    }
  }
  for (const node of inside) {
    if (node.id) {
      setAttribute(node, 'id', rename.get(node.id), patches)
      if (generated.has(node.id) && node.entries && !node.entries.has('color')) {
        setStyles(node, { color: generated.get(node.id) }, patches)
      }
    }
    for (const [name, attr] of node.attrs) {
      if (!idRefs.has(name)) continue
      insist(attr.text !== null, sourceOnly)
      setAttribute(node, name, reference(attr.text, rename), patches)
    }
  }
  return applyRanges(model.html, patches, target.from, target.to)
}

export function changeElement(files, item, change) {
  const selection = selections.get(item)
  insist(selection, stale)
  const { node, model } = selection
  const { html, selectable } = model
  insist(files === model.files && html === files['index.html'].text && model.css === files['style.css'].text, stale)
  const inside = selectable.filter(i => i.from >= node.from && i.to <= node.to)
  let next, index = selectable.indexOf(node)
  if (change?.op === 'apply') {
    next = revise(model, node, change)
  } else if (change?.op === 'delete') {
    const ids = new Set(inside.map(i => i.id).filter(Boolean))
    for (const outside of model.all) {
      if (outside.from >= node.from && outside.to <= node.to) continue
      for (const [name, attr] of outside.attrs) {
        if (ids.size && (name === 'href' || name === 'xlink:href') && attr.text?.startsWith('#')) {
          insist(!ids.has(attr.text.slice(1)), 'Update the reference to this element in HTML before deleting it.')
        }
        if (!ids.size || !idRefs.has(name)) continue
        insist(attr.text !== null && !attr.text.split(/\s+/).some(id => ids.has(id)),
          'Update the reference to this element in HTML before deleting it.')
      }
    }
    next = html.slice(0, node.from) + html.slice(node.to)
  } else if (change?.op === 'duplicate') {
    next = html.slice(0, node.to) + clone(model, node, inside) + html.slice(node.to)
    index += inside.length
  } else if (change?.op === 'earlier' || change?.op === 'later') {
    const earlier = change.op === 'earlier'
    const peer = earlier ? node.before : node.after
    insist(peer, 'Move only adjacent elements in the same container.')
    const [a, b] = earlier ? [peer, node] : [node, peer]
    next = html.slice(0, a.from) + html.slice(b.from, b.to) + html.slice(a.to, b.from) +
      html.slice(a.from, a.to) + html.slice(b.to)
    index += (earlier ? -1 : 1) * selectable.filter(i => i.from >= peer.from && i.to <= peer.to).length
  } else {
    throw Error('Choose a supported element action.')
  }
  insist(html !== next, 'No source changes to apply.')
  const updated = { ...files, 'index.html': { text: next } }
  const checked = sourceIndex(updated)
  return { files: updated, index: Math.min(index, Math.max(0, checked.items.length - 1)) }
}
