import { describe, expect, it } from 'vitest'
import { assemble, decimal, reviewOutputs, simulate, sompi } from './rehearsal.js'
const rule = source=>({language:'script',source})
const run=(source,n)=>simulate(rule(source),assemble(rule(source)),n)

describe('source compiler and bounded public number model',()=>{
  it('uses the editor assembler, records exact bytes and keeps compilation separate',()=>{
    const source=rule('7 OpEqual')
    const compiled=assemble(source)
    expect(compiled.hex).toBe('5787')
    expect(compiled.scriptId).toMatch(/^[a-f0-9]{64}$/)
    expect(compiled).not.toHaveProperty('result')
    const ok=simulate(source,compiled,'7')
    expect(ok.result).toBe('allow')
    expect(ok.trace.map(r=>r.stack)).toEqual([['7','7'],['1']])
    expect(simulate(source,compiled,'8').result).toBe('refuse')
    expect(()=>simulate(rule('6 OpEqual'),compiled,'7')).toThrow(/changed/)
    expect(()=>simulate(source,{...compiled,hex:'51'},'7')).toThrow(/does not match/)
    expect(()=>assemble({language:'silver'+'script',source:'1'})).toThrow(/compiler/)
    expect(()=>assemble(rule('4c02ab'))).toThrow(/incomplete|truncated|length/i)
    expect(()=>assemble(rule('OpImaginary'))).toThrow()
  })
  it.each([
    ['OpDup OpAdd 8 OpNumEqual','4','allow'],['5 OpLessThan','8','refuse'],
    ['Op1Sub 3 OpNumEqual','4','allow'],['Op1Add 3 OpNumEqual','4','refuse'],
    ['OpVerify 1','0','refuse'],['17 OpEqual','17','allow'],['128 OpGreaterThan','129','allow'],
    ['17 OpEqualVerify 1','16','refuse'],['17 OpEqualVerify 1','17','allow'],
    ['-4 OpAbs 4 OpNumEqual','','allow'],['OpDrop 1','99','allow'],['Op0','','refuse'],
    ['1 OpSwap OpSub 1 OpEqual','0','allow'],['1 OpMax 7 OpMin 7 OpEqual','9','allow'],
  ])('steps through %s starting at %s',(s,n,result)=>{
    expect(run(s,n).result).toBe(result)
  })
  it('rejects instructions requiring native state and never looks inside a data push',()=>{
    for (const raw of ['51ac','51e0','51a6','4c0101']) expect(()=>run(raw,'')).toThrow(/Lab|engine/)
    expect(assemble(rule('01e0')).instructionCount).toBe(1)
    expect(run('01e0','').result).toBe('allow')
    expect(()=>run('00000075a3','')).not.toThrow()
    expect(()=>run('OpSwap','2')).toThrow(/another value/)
    expect(()=>run('Op1Add','-1')).toThrow(/whole number/)
    expect(()=>run('51'.repeat(65),'')).toThrow(/64 values/)
    expect(()=>run('51'.repeat(257),'')).toThrow(/256/)
    expect(()=>run('2147483647 Op1Add','')).toThrow(/supports numbers/)
    expect(()=>run('0100','')).toThrow(/minimally/)
  })
})
const claim={kind:'Claim', available:'3',recipient:'1.725',continuing:'1.15475',change:'0.12',fee:'0.00025'}
describe('exact local output plans',()=>{
  it('checks a partial claim and full recovery down to the last unit',()=>{
    expect(reviewOutputs(claim)).toMatchObject({total:'3.00000000',units:'300000000',fee:'0.00025000'})
    expect(reviewOutputs({...claim,kind:'Recovery',recipient:'2.99975',change:'0',continuing:'0'}).units).toBe('300000000')
    expect(()=>reviewOutputs({...claim,kind:'Recovery'})).toThrow(/continuing/)
    expect(()=>reviewOutputs({...claim,change:'0.12000001'})).toThrow(/0.00000001 above/)
    expect(()=>reviewOutputs({...claim,change:'0.11999999'})).toThrow(/0.00000001 below/)
    for(const k of ['available','recipient','fee']) expect(()=>reviewOutputs({...claim,[k]:'0'})).toThrow(/positive/)
    const large={...claim,available:'90071992.54740993',recipient:'90071992.54740992',fee:'0.00000001',change:'0',continuing:'0'}
    expect(reviewOutputs(large).units).toBe('9007199254740993')
    expect(decimal(sompi('184467440737.09551615'))).toBe('184467440737.09551615')
  })
  it.each(['1e3','1.','0.0 ','0.000000001','-1','1,0','00','184467440737.09551616',false,2,null,'Infinity'])('rejects %s',value=>{
    expect(()=>sompi(value)).toThrow()
  })
})
