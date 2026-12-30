// Deliberately small numeric model. Never interpret a stateful, signature,
// historical or unknown instruction by ignoring it or assuming it succeeds.
import { decodeKaspaScript } from '../src/lib/opcodeScript.js'
import { inspectScript } from './lab/script.js'
import { sha256Hex } from '../src/lib/platform/codec.js'
import { sourceTypes } from '../src/lib/editableSource.js'

export const TOOL_VERSION='covex.test.numbers.v1'
const need = (valid, message) => { if (!valid) throw Error(message) }
const digest = value=>sha256Hex(new TextEncoder().encode(JSON.stringify(value)))
const unary = new Map([
  [0x8b,a=>a+1n], [0x8c,a=>a-1n], [0x8f,a=>-a], [0x90,a=>a<0n?-a:a],
  [0x91,a=>a===0n], [0x92,a=>a!==0n],
])
const binary = new Map([
  [0x87,(a,b)=>a===b], [0x93,(a,b)=>a+b], [0x94,(a,b)=>a-b],
  [0x9a,(a,b)=>a!==0n&&b!==0n], [0x9b,(a,b)=>a!==0n||b!==0n],
  [0x9c,(a,b)=>a===b], [0x9e,(a,b)=>a!==b], [0x9f,(a,b)=>a<b], [0xa0,(a,b)=>a>b],
  [0xa1,(a,b)=>a<=b], [0xa2,(a,b)=>a>=b], [0xa3,(a,b)=>a<b?a:b], [0xa4,(a,b)=>a>b?a:b],
])
function direct(hex, at, width) {
  const values = Array.from({length:width},(_,i)=>parseInt(hex.slice(2*(at+i+1),2*(at+i+2)),16))
  const last = values.at(-1)
  need((last&127)!==0 || (width>1 && (values.at(-2)&128)),'Use a minimally encoded numeric literal at byte '+at+'.')
  const negative=Boolean(last&128)
  values[width-1]&=127
  const n=values.reduceRight((sum,n)=>(sum<<8n)+BigInt(n),0n)
  return negative?-n:n
}
const stackOps = new Set([0x69,0x75,0x76,0x7c,0x88,0x9d])

// Availability is limited to this numeric model. Literal size, stack and
// script checks still apply to every occurrence.
export function numberModelKind(code) {
  if (!Number.isInteger(code)) return null
  if (code===0 || code===0x4f || (code>=0x51 && code<=0x60)) return 'constant'
  if (code>=1 && code<=4) return 'literal'
  return unary.has(code) || binary.has(code) || stackOps.has(code) ? 'operation' : null
}

function instructions(hex, table) {
  need(table.rows.length<=256,'Use up to 256 instructions in the local number model.')
  return table.rows.map(([offset,raw,name])=>{
    const at = Number(offset)
    const code = parseInt(raw,16)
    const step = {at,name,code}
    const kind = numberModelKind(code)
    if (kind==='constant') return {...step,n:code===0?0n:BigInt(code-0x50)}
    if (kind==='literal') return {...step,n:direct(hex,at,code)}
    need(kind==='operation',
      name+' at byte '+at+' needs a different execution engine. Use the Lab to inspect its bytes.')
    return step
  })
}
export const programIdentity = program => digest([TOOL_VERSION,program.language,program.source])

export function assemble(program) {
  need(program && Object.hasOwn(sourceTypes,program.language),'Choose a source language.')
  need(program.language==='script', sourceTypes[program.language]+' requires a separately verified compiler. Keep editing or export the source.')
  need(typeof program.source==='string' && new TextEncoder().encode(program.source).length<=100000,'Keep rules within 100,000 bytes.')
  const found=decodeKaspaScript(program.source)
  need(found.ok,found.error)
  const inspection=inspectScript(found.hex)
  let limitation=''
  try { instructions(found.hex,inspection.table) } catch (error) { limitation=error.message }
  return {version:TOOL_VERSION, identity:programIdentity(program), hex:found.hex,limitation,
    instructionCount:inspection.table.rows.length, rows:inspection.table.rows, scriptId:inspection.identifiers['Script SHA-256']}
}

export function simulate(program, artifact, argument = '') {
  need(artifact?.identity===programIdentity(program),'The rules changed. Compile again to use the current source.')
  const built=assemble(program)
  need(artifact.version===TOOL_VERSION && artifact.hex===built.hex && artifact.scriptId===built.scriptId,
    'The compiled script does not match these rules. Compile it again.')
  const list=instructions(built.hex,{rows:built.rows})
  const stack=[], trace=[]
  const push=n=>{
    const value=BigInt(n)
    need(value>=-2147483647n && value<=2147483647n, 'The local model supports numbers from −2147483647 to 2147483647.')
    need(stack.length<64,'The local model supports up to 64 values on the stack.')
    stack.push(value)
  }
  need(typeof argument==='string' && /^(?:0|[1-9]\d{0,8})?$/.test(argument),
    'Enter a whole number between 0 and 999999999 or leave the initial stack empty.')
  if (argument!=='') push(argument)
  let failure=''
  for(const {at,name,code,n} of list) {
    const pop=()=>{
      need(stack.length>0, name+' at byte '+at+' needs another value. Check the starting number and earlier instructions.')
      return stack.pop()
    }
    if(n!==undefined) push(n)
    else if (unary.has(code)) push(unary.get(code)(pop()))
    else if (binary.has(code)) {
      const b=pop(),a=pop()
      push(binary.get(code)(a,b))
    } else if (code===0x75) pop()
    else if (code===0x76) { const a=pop();push(a);push(a) }
    else if (code===0x7c) { const b=pop(),a=pop();push(b);push(a) }
    else if (code===0x69) { if (pop()===0n) failure='Verification failed at byte '+at+'.' }
    else if (code===0x88 || code===0x9d) { if (pop()!==pop()) failure='Equality failed at byte '+at+'.' }
    else throw Error('This instruction is outside the number model.')
    trace.push({at,name,stack:stack.map(String),failure})
    if(failure) break
  }
  if(!failure && stack.length!==1) failure='The model needs one final stack value. It found '+stack.length+'.'
  if(!failure && stack[0]===0n) failure='The last value is zero.'
  return {result:failure?'refuse':'allow',reason:failure||'One nonzero value remains.',trace,
    scriptId:built.scriptId,model:TOOL_VERSION}
}

export function sompi(text) {
  need(typeof text==='string' && /^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/.test(text),
    'Use a nonnegative amount with up to eight decimal places.')
  const [whole,fraction='']=text.split('.')
  const n=BigInt(whole)*100000000n+BigInt(fraction.padEnd(8,'0'))
  need(n<=18446744073709551615n,'The amount is above the supported range.')
  return n
}
export function decimal(units) {
  const s=BigInt(units).toString().padStart(9,'0')
  return s.slice(0,-8)+'.'+s.slice(-8)
}
export function reviewOutputs(input) {
  const {kind,available,recipient,continuing,change,fee}=input
  need(['Claim','Recovery'].includes(kind),'Choose Claim or Recovery.')
  const [before,payment,left,refund,cost]=[available,recipient,continuing,change,fee].map(sompi)
  need(before>0n && payment>0n && cost>0n,'Use positive input, recipient and fee amounts.')
  need(kind!=='Recovery'||left===0n,'A full recovery must leave no continuing balance.')
  const total=payment+left+refund+cost
  need(total===before,'Outputs and fee are '+decimal(total>before?total-before:before-total)+(total>before?' above ':' below ')+'the input.')
  return {kind,available:decimal(before),recipient:decimal(payment),continuing:decimal(left),
    change:decimal(refund),fee:decimal(cost),total:decimal(total),units:total.toString()}
}
