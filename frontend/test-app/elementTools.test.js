import { describe, expect, it } from 'vitest'
import { inspectElements, changeElement } from './elementTools.js'

const files = (html, css = '') => ({
  'index.html': { text: html }, 'style.css': { text: css },
  'app.js': { text: 'const x = "untouched"' }, 'docs/info.txt': { text: 'Keep me' },
})
const edit = (source, index, change) => changeElement(source, inspectElements(source).items[index], change)
const html = result => result.files['index.html'].text

describe('Design source boundaries', () => {
  it('finds exact spans, handles wrappers and excludes author code, hidden content and foreign trees', () => {
    const body = '<MAIN><h1 ID="a" title="a > b">A &amp; B 🖋</h1><p>Hello</p></MAIN>'
    const source = files('<!DOCTYPE html><html lang="en"><head><title>Doc</title><style>x{}</style></head>\r\n<body>' +
      '<!--<p>comment</p>--><template><p>fixture</p></template><svg><title>art</title></svg>' +
      '<div hidden><p>private</p></div><script>window.alert("<p>ignored</p>")</script>' + body + '</body></html>')
    const result = inspectElements(source)
    expect(result.items.map(item => item.tag)).toEqual(['main', 'h1', 'p'])
    const [main, heading] = result.items
    expect(source['index.html'].text.slice(main.from, main.to)).toEqual(body)
    expect(heading).toMatchObject({ depth: 1, line: 2, id: 'a', text: 'A & B 🖋', title: 'a > b' })
  })

  it('never promotes an untrusted element attribute, script body or an ambiguous parent to a selectable control', () => {
    const source = files('<section><script>void 0</script><button onClick="window.example = 1">X</button>' +
      '<span>safe</span><div inert>hidden</div><div is="custom-element"><i>locked</i></div></section><p>OK</p>')
    const { items } = inspectElements(source)
    expect(items.map(i => i.tag)).toEqual(['span', 'p'])
    expect(items[0].later).toBe(false)
    expect(items[1].earlier).toBe(false)
  })

  it('omits explicitly hidden subtrees and inline styles rejected by the preview', () => {
    const source = files('<div style="display: none"><p>draft</p></div><i style="visibility:hidden">hidden</i>' +
      '<div style="content-visibility: hidden;"><p>private</p></div><p style="background:url(unavailable)">private</p>' +
      '<section aria-hidden="true"><p>draft</p></section><p>Visible</p>')
    expect(inspectElements(source).items.map(item => item.text)).toEqual(['Visible'])
  })

  it('refuses browser-repaired paragraph, interactive and table parents', () => {
    for (const html of ['<p>First<div>Second</div></p>', '<button><button>Inner</button></button>',
      '<p><hr></p>', '<table>Hidden text<tr><td>x</td></tr></table>', '<p><body><p>Oops</p></body></p>']) {
      expect(inspectElements(files(html)).items).toHaveLength(0)
    }
  })

  it('counts copied text and comment nodes against the preview budget before changing source', () => {
    const element = '<p>One &amp; two</p>'
    const source = files(element.repeat(256))
    expect(inspectElements(source).items).toHaveLength(256)
    expect(() => edit(source, 0, { op:'duplicate' })).toThrow(/512/)
    expect(inspectElements(files('<!-- reference -->' + element.repeat(256))).items).toHaveLength(0)
  })

  it.each([
    '<p>missing close', '<p><i>mismatch</p>', '<div id=x id=y>duplicate attribute</div>',
    '<p id="a">one</p><p id="a">two</p>', '<li>one<li>two', '<p/>', '<p>bad\0text</p>',
    '<p>'.repeat(12000), '<div>'.repeat(25) + 'too deep' + '</div>'.repeat(25), '<p>item</p>'.repeat(513),
  ])('keeps malformed, ambiguous or oversized documents read-only %#', source => {
    const result = inspectElements(files(source))
    expect(result.items).toHaveLength(0)
    expect(result.reason).toBeTruthy()
  })

  it('treats text containing embedded children, retained comments or unknown entities as structural', () => {
    const source = files('<div>Hi <em>you</em>!</div><p><!-- keep -->words</p><p>AT&copy;</p>')
    for (const index of [0, 2, 3]) {
      const item = inspectElements(source).items[index]
      expect(item.text).toBeNull()
      expect(() => edit(source, index, { op: 'apply', text: 'erase' })).toThrow()
    }
    expect(html(edit(source, 1, { op: 'apply', text: 'all' }))).toBe(
      '<div>Hi <em>all</em>!</div><p><!-- keep -->words</p><p>AT&copy;</p>')
  })

  it('maintains source ownership and rejects stale or forged offsets', () => {
    const source = files('<p>before</p>')
    const item = inspectElements(source).items[0]
    expect(() => changeElement(files('<p>after!</p>'), item, { op: 'delete' })).toThrow()
    expect(() => changeElement(source, { ...item, from: 0 }, { op: 'delete' })).toThrow()
    expect(() => changeElement(source, item, { op: 'eval' })).toThrow()
  })
})

describe('Constrained visual changes', () => {
  it('updates precisely the selected label and text in one undo snapshot without normalizing custom HTML', () => {
    const prefix = '🥬\r\n<!-- preceding -->\r\n<div data-foreign="abc">\r\n '
    const suffix = '\r\n</div>\r\n<!-- trailing --><style>body{display:grid}</style>'
    const source = files(prefix + '<P  title=\'simple\'  class=muted >A&nbsp;B</P>' + suffix, '.muted { font: inherit }')
    const result = edit(source, 1, { op: 'apply', text: '<img> & "no"', title: "You’re 'here'", label: '"arrive" & see' })
    expect(html(result)).toBe(prefix + '<P  title=\'You’re &#39;here&#39;\'  class=muted  aria-label="&quot;arrive&quot; &amp; see">&lt;img&gt; &amp; "no"</P>' + suffix)
    expect(result.files['style.css']).toBe(source['style.css'])
    expect(result.files['app.js']).toBe(source['app.js'])
    expect(result.files['docs/info.txt']).toBe(source['docs/info.txt'])
    expect(source['index.html'].text).toContain('A&nbsp;B')
    expect(inspectElements(result.files).items[result.index]).toMatchObject({
      text: '<img> & "no"', title: "You’re 'here'", label: '"arrive" & see',
    })
  })

  it('edits a supported inline declaration without changing adjacent CSS, repeated styles or unrelated HTML', () => {
    const source = files('<button type="button" style="border: 0; color:red; padding: 2px; ">Check</button>', '#other { padding: 0; }')
    const next = edit(source, 0, { op: 'apply', styles: {
      padding: '6px', 'margin-block': '10px', 'font-size': '18px', 'font-weight': '600',
      'text-align': 'center', color: '#72e3cc',
    } })
    expect(html(next)).toContain('border: 0; color:#72e3cc; padding: 6px; ')
    expect(next.files['style.css']).toBe(source['style.css'])
    const item = inspectElements(next.files).items[0]
    expect(item.styles).toMatchObject({ padding: '6px', 'margin-block': '10px', 'font-weight': '600', 'font-size': '18px' })
    const changed = edit(next.files, 0, { op: 'apply', styles: { 'font-size': '21px', 'margin-block': '' } })
    expect(html(changed)).toContain('font-size: 21px')
    expect(html(changed).match(/font-size:/g)).toHaveLength(1)
    expect(html(changed)).not.toContain('margin-block:')
  })

  it('preserves complex or conflicting authored CSS and leaves direct text edits available', () => {
    for (const style of ['color: red !important', 'padding:1px;padding:2px', 'content: &quot;a;b&quot;', 'display: var(--name, red)']) {
      const source = files('<p style="' + style + '">Old</p>')
      expect(inspectElements(source).items[0].styles).toBeNull()
      expect(() => edit(source, 0, { op: 'apply', styles: { padding: '6px' } })).toThrow()
      expect(html(edit(source, 0, { op: 'apply', text: 'Updated' }))).toBe('<p style="' + style + '">Updated</p>')
    }
  })

  it('respects validated values, control ownership, preview budgets and supported field boundaries', () => {
    for (const change of [
      { onclick: 'alert(1)' }, { text: '\0' }, { title: 'x'.repeat(1025) }, { text: '\ud800' },
      { styles: { width: '9999px' } }, { styles: { 'font-weight': '42' } },
      { styles: { padding: '-1px' } }, { styles: { color: 'var(--x)' } },
      { styles: { 'font-size': '0px' } }, { styles: { 'text-align': 'left;display:none' } },
      { styles: { 'margin-block': '20000px' } }, { styles: { color: '#fff" onclick="x' } },
    ]) expect(() => edit(files('<p>safe</p>'), 0, { op: 'apply', ...change })).toThrow()
    expect(() => edit(files('<p>' + 'a'.repeat(17000) + '</p>'), 0, { op: 'duplicate' })).toThrow()
  })
})

describe('Source order, duplicate and delete', () => {
  it('moves complete adjacent subtrees, preserving separators, nested offsets and unaffected bytes', () => {
    const a = '<h2>A</h2>', b = '<div>Hi <span>B</span></div>', gap = '\r\n  '
    const source = files('<main>' + a + gap + b + '</main>')
    const next = edit(source, 2, { op: 'earlier' })
    expect(html(next)).toBe('<main>' + b + gap + a + '</main>')
    expect(inspectElements(next.files).items[next.index].tag).toBe('div')
    const restored = edit(next.files, next.index, { op: 'later' })
    expect(html(restored)).toBe(source['index.html'].text)
    expect(restored.index).toBe(2)
    expect(() => edit(source, 0, { op: 'earlier' })).toThrow()
    expect(() => edit(source, 1, { op: 'earlier' })).toThrow()
    expect(() => edit(source, 3, { op: 'later' })).toThrow()
  })

  it('never crosses a boundary of author text, comments or code', () => {
    for (const gap of ['<!-- preserve -->', ' or ', '<script>void 0</script>', '<i hidden>secret</i>']) {
      const source = files('<p>A</p>' + gap + '<p>B</p>')
      expect(() => edit(source, 0, { op: 'later' })).toThrow()
      expect(() => edit(source, 1, { op: 'earlier' })).toThrow()
      expect(html(edit(source, 0, { op: 'delete' }))).toBe(gap + '<p>B</p>')
    }
  })

  it('duplicates a nested tree with collision-free IDs and rewires internal label relationships only', () => {
    const section = '<section id="card"><h2 id="caption">One</h2><button aria-labelledby="caption ext">Go</button></section>'
    const source = files(section + '<p id="caption-copy">Two</p><p id="ext">Extra</p>')
    const next = edit(source, 0, { op: 'duplicate' })
    expect(html(next)).toContain(section + '<section id="card-copy"><h2 id="caption-copy-2">One</h2><button aria-labelledby="caption-copy-2 ext">Go</button></section>')
    expect(inspectElements(next.files).items[next.index].id).toBe('card-copy')
    expect(() => edit(source, 1, { op: 'delete' })).toThrow()
    expect(html(edit(next.files, next.index, { op: 'delete' }))).toBe(source['index.html'].text)
  })

  it('carries standard Studio colors to the copy and keeps script and custom styles independent', () => {
    const source = files('<h1 id="element-ffee">Title</h1>\n', '#element-ffee { color: #fedcba; }')
    const result = edit(source, 0, { op: 'duplicate' })
    const copy = inspectElements(result.files).items[result.index]
    expect(copy.id).not.toEqual('element-ffee')
    expect(copy.styles.color).toEqual('#fedcba')
    expect(result.files['style.css']).toBe(source['style.css'])
    expect(result.files['app.js']).toBe(source['app.js'])
  })

  it('preserves local fragment links and never aliases an external ID on delete', () => {
    const source = files('<a href="#intro">Read</a><p id="intro">Introduction</p>')
    expect(() => edit(source, 0, { op:'delete' })).toThrow(/reference/)
    const other = files('<a href="#other">Read</a><p id="intro">Introduction</p>')
    expect(html(edit(other, 0, {op:'delete'}))).toBe('<a href="#other">Read</a>')
  })
})
