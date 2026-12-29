// Public inventory. Authorization belongs to eligibility.js and the service.
// A label, a deep link or an imported file cannot turn an operation on.
import { NETWORKS } from './environment.js'
import { hostedTools } from './lab/extra/hostedTools.js'
export const version='covex.test.catalog.v1'
const local='Ready locally', setup='Setup required', planned='Awaiting protocol support'
const all=Object.keys(NETWORKS)
const nets=all.filter(k=>k!=='local')
export const availability = [local,'Ready on testnet',setup,'Temporarily unavailable',planned]
const actions = [
  ['project.new','Projects','Start a project','/build','edit','Write your own rules or begin with an empty interface.'],
  ['project.open','Projects','Import as a new draft','/recover','import','Review editable source and embedded references before creating a separate copy.'],
  ['project.export','Projects','Take your source with you','/recover','export','Save rules, interface files and public checks without wallet or deployment information.'],
  ['project.files','Projects','Find saved projects','/explore','inspect','Search the projects saved in this browser for the selected environment.'],
  ['project.design','Studio','Edit the page visually','/design','edit','Add and arrange text, headings and buttons while keeping the source editable.'],
  ['project.code','Studio','Edit HTML, CSS and JavaScript','/studio','edit','Write your interface and keep its files alongside the rules.'],
  ['project.preview','Studio','Try a local interface','/studio#preview','preview','Check layout, button events and sample values in an isolated preview.'],
  ['build.assemble','Build','Compile a Kaspa script','/build','compile','Turn assembly or complete hex into script bytes. Check the boundaries of data pushes.'],
  ['build.branch','Build','Test a rule with different inputs','/build#simulation','simulate','Step through a small number model and compare success with refusal.'],
  ['build.claim','Review','Rehearse a claim','/activity#review','review','Reconcile an input, payment, continuing balance, change and a fee in exact units.'],
  ['build.exit','Review','Rehearse a recovery','/recover#review','review','Check that a full exit accounts for every unit and leaves no continuing balance.'],
  ['history.review','Review','Inspect local results','/activity','inspect','Review the local checks recorded during this session.'],
  ['status.inspect','Environment','Check service identity','/status','inspect','Compare the test release and the status service without requesting a wallet.'],
  ['status.download','Environment','Prepare a diagnostic report','/status#diagnostics','export','Preview a local summary with no files, accounts or transaction data.'],
  ...hostedTools.map(tool=>['lab.'+tool.key,'Lab',tool.title,'/lab#'+tool.key,'inspect',tool.intro]),
]
const blocked = [
  ['build.silver','Build','Compile SilverScript or Argent','/build','compile','A reviewed compiler for the selected environment is required. Edit the source here or take a copy to an isolated compiler.',all],
  ['lab.native','Lab','Run both Testnet 14 instruction modes','/lab#script','inspect','Build the pinned native helper on your computer. Read both outputs here with a matching script and budget.',['testnet-14']],
  ['network.read','Network','Read test network state','/status','node-read','The service needs an approved node, fresh network identity and a verified index. Inspect a local node report in the Lab.'],
  ['wallet.open','Wallet','Review with a test wallet','/status','wallet-review','A separate wallet adapter must confirm the selected chain and account. Use the local output review first.'],
  ['wallet.sign','Wallet','Approve a test operation','/status','sign-test','Approval requires a compatible test wallet, an independently verified node and an exact plan.'],
  ['wallet.broadcast','Wallet','Submit and reconcile a test transaction','/activity','broadcast-test','A verified submission service, active rules and a test wallet must agree on one chain instance.'],
  ['wallet.claim','Wallet','Claim from a test contract','/activity#review','claim-test','A matching test contract and wallet are required. Rehearse a claim with synthetic values.'],
  ['wallet.recover','Wallet','Recover a test output','/recover#review','recover-test','Recovery requires the correct network instance, output history and authorization. Rehearse the amounts locally.'],
  ['wallet.payment','Wallet','Review test funding','/activity#review','pay-test','Test funding requires a supported provider and a fresh fee review. Compare the output totals locally.'],
  ['assets.move','Assets','Move a test asset','/lab#assets','asset-transfer','The asset contract, permissions, source outputs and validator must all be verified. Inspect a proposed state change locally.'],
  ['assets.link','Assets','Update linked contracts','/lab#assets','link-test','Verify the complete transaction and all required continuations against compatible contracts.'],
  ['program.guest','Programs','Run a compatible guest','/lab#replay','guest-replay','A matching deployment, complete authenticated history and a supported runtime are required. Review a local checkpoint instead.',['testnet-10','simnet']],
  ['program.proof','Programs','Verify a proof','/lab#journal','proof-check','An independently reviewed verifier and supported proof format must be available. Check the journal structure locally.',nets,planned],
  ['program.settlement','Programs','Check enforceable settlement','/lab#journal','settlement-review','Settlement needs an enforceable contract, authenticated output state and active network rules.',nets,planned],
]

function entry([id,area,title,route,operation,purpose,targets=all,status=local]) {
  const experimental = id.startsWith('program.') || ['lab.journal','lab.replay'].includes(id)
  const evidence = id.startsWith('lab.') ? 'test-app/lab/inspections.test.js'
    : status!==local ? 'test-app/eligibility.test.js'
      : id.startsWith('build.') ? 'test-app/rehearsal.test.js'
        : id.startsWith('project.') ? 'test-app/check-workspace.mjs' : 'test-app/check-shell.mjs'
  const checked = status===local && (id.startsWith('build.') || id.startsWith('lab.')) ? '2026-12-29' : null
  return Object.freeze({id,area,title,route,operation,purpose,targets:Object.freeze([...targets]),status,
    owner:'Covex Studio',experimental,evidence,checked,
    version: id.startsWith('build.') ? 'covex.test.numbers.v1' : id.startsWith('project.') ? 'covex.editable.v1' : version,
    retention: area==='Projects'||area==='Studio'||area==='Build'
      ? 'Drafts are saved only in this browser when you choose Save.' : 'Inputs stay in this tab unless you export them.',
    requirements:status===local?'Use a current browser. No wallet or node is needed.':purpose,
    rules:status===local?'Local only':'Active rules and a verified network instance required',
  })
}
export const catalog = Object.freeze([...actions.map(entry),...blocked.map(row=>entry([
  ...row.slice(0,6),row[6]||nets,row[7]||setup,
]))])

export function filterCatalog({text='',target='',area='',status='',research=false}={}) {
  const words=text.trim().toLowerCase().split(/\s+/)
  return catalog.filter(item=>{
    if (!research && item.experimental) return false
    if (target && !item.targets.includes(target)) return false
    if (area && area!==item.area) return false
    if (status && status!==item.status) return false
    const haystack=[item.id,item.title,item.purpose,item.area,item.operation,...item.targets.map(t=>NETWORKS[t])].join(' ').toLowerCase()
    return words.every(w=>haystack.includes(w))
  })
}
