import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import Lab from './Lab.jsx'
import { inspectScript } from './script.js'
import { tools } from './tools.js'

const environment = { service: 'offline', revision: 'ab'.repeat(20), status: null }

it('exposes five hosted tools without the standalone inventory reader or automatic analysis', () => {
  for (const tool of tools) {
    const html = renderToStaticMarkup(<Lab environment={environment} network="local" routeFragment={'#' + tool.key} />)
    expect(html.match(/<a href="\/lab#/g)).toHaveLength(5)
    expect(html).toContain('href="/lab#' + tool.key + '" aria-current="page"')
    expect(html).toContain(tool.action)
    expect(html).toContain('aria-label="Open file for ' + tool.main + '"')
    expect(html).toContain('aria-describedby="lab-main-hint"')
    expect(html).not.toContain('Inventory')
    expect(html).not.toContain('id="lab-result-heading"')
  }
})

it('offers the standalone comparison field only for local and Testnet 14 review', () => {
  for (const network of ['local', 'testnet-14', 'testnet-10', 'simnet']) {
    const html = renderToStaticMarkup(<Lab environment={environment} network={network} routeFragment="#script" />)
    expect(html).toContain('Decode script')
    if (['local', 'testnet-14'].includes(network)) {
      expect(html).toContain('Open file for Native comparison')
    } else {
      expect(html).not.toContain('Open file for Native comparison')
      expect(html).toContain('Local simulation or Testnet 14')
    }
  }
})

it('imports the release-helper flag vector, binds the generated command and rejects instructions outside that profile', () => {
  // Produced by the pinned release CLI with "51e07551" and a 1,000,000-unit budget.
  const digest = '2e4c47d412b899bf29c4ae095a1c7fe3269a8b0b21af8a34b73d88540e09a3d1'
  const native = {
    schema: 'covex.test.tn14.comparison.v1',
    runs: [false, true].map(enabled => ({
      target: 'testnet-14', mode: 'standalone', budgetScriptUnits: '1000000',
      engineRevision: '546fd3cde8b0d6c3204818e4ec6d19b0649c3297', scriptSha256: digest, scriptBytes: 4,
      flags: { pqOpcodes: enabled, sigOpScriptUnits: '100000' },
      outcome: enabled ? 'accepted' : 'rejected', usedScriptUnits: enabled ? '36' : '0',
    })),
  }
  const result = inspectScript('51 e0 75 51', JSON.stringify(native))
  expect(result.facts['Change in script units']).toBe('36')
  expect(result.helper).toBe('./scripts/tn14-lab/target/release/covex-tn14-lab --budget 1000000 --expect-sha256 ' + digest + ' < public.hex')
  expect(inspectScript('ac').helper).toBeNull()
  expect(inspectScript('4c01ac').helper).toBeNull()
  expect(inspectScript('01ac').helper).toMatch(/--expect-sha256 [a-f0-9]{64} < public\.hex$/)
  expect(() => inspectScript('51 $(unexpected)')).toThrow(/hexadecimal/)
})
