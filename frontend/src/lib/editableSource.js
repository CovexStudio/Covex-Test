// Shared by the regular Studio importer and the separate rehearsal application.
// Nothing in this format grants permission or restores a chain identity.
import { readSpendJson } from './spendJson.js'
import { sha256Hex } from './platform/codec.js'

export const EDITABLE_FORMAT = 'covex.editable.v1'
export const EDITABLE_LIMIT = 512 * 1024
export const sourceTypes = Object.freeze({script:'Kaspa script', silverscript:'SilverScript', argent:'Argent'})
const utf8 = new TextEncoder()
const check = (condition, reason) => { if (!condition) throw Error(reason) }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const shape = (value, names) => object(value) && Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value,k))
const total = text => utf8.encode(text).length
const sum = body => sha256Hex(utf8.encode(JSON.stringify(body)))
const secret = /-{5}BEGIN [^\n]*PRIVATE KEY-{5}|\b(?:[xt]prv[a-zA-Z0-9]{64,}|gh[pours]_[a-zA-Z0-9_]{28,}|github_pat_[a-zA-Z0-9_]{30,})\b|\b(?:authorization|private[_ -]?key|mnemonic|(?:seed|recovery)[_ -]?phrase|access[_ -]?token|bearer[_ -]?token|client[_ -]?secret|api[_ -]?key|passphrase|signed[_ -]?(?:tx|transaction)|pending[_ -]?(?:spend|operation)|wallet[_ -]?session|signed[_ -]?payload|signatures?|password|deployment[_ -]?id|private[_ -]?witness|signature[_ -]?hex|proof[_ -]?bytes|outpoint)["']?\s*[:=]\s*["']?[^\s"'};,]|(?:https?|wss?):\/\/[^/\s@]+:[^/\s@]+@/i
function publicText(text, bytes) {
  check(typeof text === 'string' && !text.includes('\0') && !/[\uD800-\uDFFF]/u.test(text) &&
    text.length <= bytes && total(text) <= bytes, 'Use valid UTF-8 text within the file size limit.')
  const decoded=text.replace(/\\u([\da-f]{4})|\\x([\da-f]{2})/gi,(_,four,two)=>String.fromCharCode(parseInt(four||two,16)))
  check(!secret.test(decoded) && !/[?&](?:access_token|token|key|auth|api_key)=[^&\s"'<>]+/i.test(decoded), 'Remove credentials, authorization data and transaction references before transferring source.')
  return text
}
function label(value) {
  const name = publicText(value,320)
  check(name.trim() && Array.from(name).length <= 80 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name),
    'Choose a single-line name of up to 80 characters.')
  return name
}
export function blankSource(name = 'Untitled project') {
  return {name, program:{language:'script',source:''}, files:{
    'index.html':{text:''}, 'style.css':{text:''}, 'app.js':{text:''},
  }, cases:[]}
}

function checkPath(path) {
  check(!path.includes('..') && (path.toLowerCase()!=='covex-canvas.json' || path==='covex-canvas.json'),
    'Use a Studio-compatible path without double dots or a renamed canvas.')
  const parts = path.split('/')
  check(path.length <= 160 && parts.length <= 6 &&
    parts.every(p=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p) && !p.endsWith('.') &&
      !/^(?:constructor|__proto__|prototype|con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(p)) &&
    /\.(?:html|css|js|json|txt|md|png|jpe?g|webp)$/.test(path),
  'Use short relative paths and supported text or image files.')
}
function publicFile(path, value) {
  checkPath(path)
  const type = path.split('.').at(-1)
  if (['png','jpg','jpeg','webp'].includes(type)) {
    check(shape(value,['base64']) && typeof value.base64 === 'string' && value.base64.length <= 256 * 1024 &&
      value.base64.length >= 24 && /^[\da-zA-Z+/]+={0,2}$/.test(value.base64), 'Use a small local image in base64.')
    let data
    try { data = atob(value.base64) } catch { throw Error('This image is not valid base64.') }
    const ok = type === 'png' ? data.startsWith('\x89PNG\r\n\x1a\n') && data.slice(12,16) === 'IHDR'
      : type === 'webp' ? data.startsWith('RIFF') && data.slice(8,12) === 'WEBP'
        : data.startsWith('\xff\xd8\xff') && data.endsWith('\xff\xd9')
    check(btoa(data) === value.base64 && ok, 'The image format does not match the file name.')
    return {base64:value.base64}
  }
  check(shape(value,['text']), 'Only editable text or local image files can be moved.')
  return {text:publicText(value.text,192*1024)}
}

function sourceCopy(input) {
  check(shape(input,['name','program','files','cases']) && shape(input.program,['language','source']) &&
    typeof input.program.language==='string' && Object.hasOwn(sourceTypes,input.program.language),
  'Open an editable source project. Keep deployment and recovery records in their original environment.')
  const name = label(input.name)
  const program = {language:input.program.language,source:publicText(input.program.source,100000)}
  check(object(input.files) && ['index.html','style.css','app.js'].every(k=>Object.hasOwn(input.files,k)) &&
    Object.keys(input.files).length<=64, 'Keep the three interface files and use up to 64 local files.')
  const paths = Object.keys(input.files).sort()
  check(new Set(paths.map(p=>p.toLowerCase())).size===paths.length, 'Give every project file a distinct name.')
  const lowered = new Set(paths.map(p=>p.toLowerCase()))
  check(paths.every(path=>{
    const segments = path.toLowerCase().split('/')
    return segments.every((_,i)=>!lowered.has(segments.slice(0,i).join('/')))
  }), 'A local file cannot also be used as a folder.')
  const files = Object.fromEntries(paths.map(path=>[path,publicFile(path,input.files[path])]))
  check(Array.isArray(input.cases) && input.cases.length<=40,'Keep up to 40 public number checks.')
  const cases=input.cases.map(item=>{
    check(shape(item,['name','argument','expected']) && typeof item.argument==='string' &&
      /^(?:0|[1-9]\d{0,8})$/.test(item.argument) && ['allow','refuse'].includes(item.expected),
    'Use a public test number and its expected result. Private witnesses cannot be exported.')
    return {name:label(item.name),argument:item.argument,expected:item.expected}
  })
  return {name,program,files,cases}
}

export function reviewSource(input) {
  const project = sourceCopy(input)
  const fields = [['Project name',project.name],['Rules',project.program.source],
    ...Object.entries(project.files).filter(([,f])=>Object.hasOwn(f,'text')).map(([path,f])=>[path,f.text]),
    ...project.cases.map((c,i)=>['Check '+(i+1),c.name])]
  const flags = [
    ['Address', /\bkaspa(?:test|sim|dev)?:[a-z0-9]{12,}/i],
    ['Public key or identifier', /\b(?:0x)?(?:0[23])?[0-9a-f]{64}\b/i],
    ['Network reference', /\b(?:testnet(?:[-_ ]?\d+)?|mainnet|simnet|devnet|kaspatest|kaspasim|kaspadev)\b/i],
    ['External destination', /(?:https?|wss?):\/\/|(?:src|href)\s*=\s*['"]\/\/|(?:localhost|127\.0\.0\.1)(?=[:/]|$)/i],
  ]
  const references = fields.flatMap(([field,text])=>flags.filter(([,test])=>test.test(text)).map(([kind])=>({field,kind})))
  const payload = {format:EDITABLE_FORMAT,project}
  const checksum = sum(payload)
  const text = JSON.stringify({...payload,checksum},null,2)
  check(total(text)<=EDITABLE_LIMIT, 'This project is over 512 KiB. Reduce the size of its files before export.')
  return {project,checksum,text,references,bytes:total(text)}
}

export function readEditable(text) {
  check(typeof text==='string' && text.length<=EDITABLE_LIMIT && total(text)<=EDITABLE_LIMIT,'Open an editable project of up to 512 KiB.')
  const data = readSpendJson(text,EDITABLE_LIMIT)
  check(shape(data,['format','project','checksum']) && data.format===EDITABLE_FORMAT,
    'Choose a Covex editable project. A recovery package must stay with its original network.')
  const copy = reviewSource(data.project)
  check(typeof data.checksum==='string' && data.checksum===copy.checksum,'This file has changed since export. Ask for a new copy.')
  return copy
}
