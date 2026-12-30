import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workspace from './Workspace.jsx'
import { createOperationScope } from './eligibility.js'
import { ROUTES } from './environment.js'

const shell=readFileSync(new URL('./main.jsx',import.meta.url),'utf8')
const style=readFileSync(new URL('./workspace.css',import.meta.url),'utf8')
const unavailable=()=>{throw Error('No external access during rendering')}
beforeEach(()=>{
  vi.stubGlobal('crypto',{getRandomValues:bytes=>bytes.fill(43)})
  vi.stubGlobal('fetch',unavailable)
})
afterEach(()=>vi.unstubAllGlobals())

describe('Test header and introduction',()=>{
  it('groups the optional wallet action with the theme and mobile menu without inventing access',()=>{
    expect(shell).toMatch(/className="tc-actions"[^]*\{themeSwitch\}[^]*className="tc-wallet"[^]*className="tc-icon tc-menu-trigger"/)
    expect(style).toMatch(/\.tc-wallet:empty\s*\{\s*display:\s*none/)
    expect(shell).toContain('aria-label="Covex Test"')
  })
  it('uses the existing confirmed network change without trusting links',()=>{
    expect(shell).toContain('registerNetworkSwitch')
    expect(shell).toContain('networkSwitch.current?.(event.target.value)')
    expect(shell).not.toContain('selectNetwork(event.target.value)')
    expect(shell).toContain('Object.entries(NETWORKS)')
  })
  it('preserves direct native actions and a single feature search in the local workspace',()=>{
    const page={revision:'ab'.repeat(20),service:'offline',status:null,refresh:unavailable}
    const access=createOperationScope('local',page)
    try{
      const html=renderToStaticMarkup(<Workspace route="/" routeFragment="" theme="dark" network="local"
        navigate={unavailable} selectNetwork={unavailable} registerNetworkSwitch={unavailable}
        registerExport={unavailable} environment={{...page,...access}}/>)
      expect(html).toContain('<h1>Test a <span>covenant</span></h1>')
      expect(html.match(/<h1/g)).toHaveLength(1)
      for(const name of ['New project','Open project','Find a test feature','Recent projects','Browse test features']){
        expect(html.split(name)).toHaveLength(2)
      }
      for(const href of ['/features','/activity','/recover','/lab','/status']){
        expect(html).toContain('href="'+href+'"')
        expect(Object.hasOwn(ROUTES,href)).toBe(true)
      }
    }finally{access.retire()}
  })
})
