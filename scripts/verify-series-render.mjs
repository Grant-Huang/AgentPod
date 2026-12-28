// Run after npm run build. Only synthetic data is bundled into the temporary page.
import { build } from 'esbuild'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { SeriesEvidence } from '../server/harness/seriesEvidence.ts'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const series = new SeriesEvidence()
for (const center of [100, 200]) {
  const points = Array.from({length:53}, (_,i)=>({subgroup:i+1,value:center+(i===19?30:i%2)}))
  series.project({chart:{center,ucl:center+20,lcl:center-20,points}}, {dimension:'group'+center}, 'fixture', true)
}
const components = series.charts()
assert.equal(components.length,2)
const css = readdirSync('dist/assets').find(name=>/^index-.*\.css$/.test(name))
assert.ok(css,'Run npm run build first')
const bundle = await build({
  stdin:{loader:'jsx',resolveDir:process.cwd(),contents:`
    import {createRoot} from 'react-dom/client'
    import {A2UISurfaceRenderer} from './src/components/A2UISurfaceRenderer.tsx'
    const surface = {components:${JSON.stringify(components)}}
    createRoot(document.querySelector('main')).render(<A2UISurfaceRenderer surface={surface}/>)
  `},jsx:'automatic',bundle:true,write:false,define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'}
})
const browser = await chromium.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/chromium'})
try {
  const tab = await browser.newPage({viewport:{width:1400,height:1600}})
  const errors = []
  tab.on('pageerror',err=>errors.push(err.message))
  await tab.setContent('<!doctype html><main></main>')
  await tab.addStyleTag({content:readFileSync(join('dist/assets',css),'utf8')})
  await tab.addScriptTag({content:bundle.outputFiles[0].text})
  await tab.waitForFunction(()=>document.querySelectorAll('svg.recharts-surface circle').length===106,null,{timeout:15000})
  const report = await tab.evaluate(()=>{
    const plots = [...document.querySelectorAll('svg.recharts-surface')].filter(p=>p.querySelector('.recharts-line'))
    return plots.map(p=>{
      const dots = [...p.querySelectorAll('circle')]
      const box = p.getBoundingClientRect()
      return [box.width>0 && box.height>0, dots.length, dots.flatMap((d,i)=>d.getAttribute('r')==='5'?[i+1]:[]),
        p.querySelectorAll('.recharts-reference-line-line').length,
        new Set(dots.map(d=>d.getAttribute('cx'))).size]
    })
  })
  assert.deepEqual(errors,[])
  assert.deepEqual(report,[[true,53,[20],3,53],[true,53,[20],3,53]])
  const text = await tab.locator('main').innerText()
  for(const label of ['group100','group200','CL 100 · UCL 120 · LCL 80','CL 200 · UCL 220 · LCL 180','n=53']) assert.ok(text.includes(label),label)
} finally {
  await browser.close()
}
console.log('Chromium verified both 53-point charts, three reference lines each and outliers at point 20.')
