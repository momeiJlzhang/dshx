import test from 'node:test'
import assert from 'node:assert/strict'
import { choiceKey,codexGroups,createCatalog } from '../src/model-catalog.mjs'
import { agyGroups,configureAgy } from '../src/agy.mjs'
import { discoverCatalog } from '../src/model-discovery.mjs'
import { codexEffort } from '../src/codex-cli.mjs'
import { followSender,checkedRoles,transportRoles } from '../src/roles.mjs'
import { createController } from '../plugin/role-controls/host.mjs'

const raw=(slug,levels,visibility='list')=>({slug,visibility,display_name:slug,default_reasoning_level:'medium',
  supported_reasoning_levels:levels.map(effort=>({effort})),base_instructions:'private text'})
const codex=codexGroups({models:[
  raw('gpt-6.3-astra',['low','medium','high','xhigh','max','ultra']),
  raw('future-model',['medium','high']),raw('invisible',['low'],'hide'),raw('no-level',[])
]})
const agy=[
  {id:'gemini-4-carbon',name:'Gemini 4 Carbon',source:'agy',levels:['low','medium','high'],preferred:'medium'},
  {id:'planner',name:'Planner',source:'agy',levels:[]}
]
const catalog=createCatalog([...codex,...agy],{'codex-cli':{count:3},agy:{count:2}})
const low='agy/gemini-4-carbon/low',ultra='codex-cli/gpt-6.3-astra/ultra'
const mixed={...followSender,plan:low,review:ultra}
const agent={id:'a',ctx:{get:key=>key==='agentPresets'?{composedPreset:()=>'dshx'}:undefined},session:{header:{}},
  model:{current:()=>({provider:'deepseek-official',model:'deepseek-v4-pro',reasoningEffort:'max'})}}
function fakeAgy() {
  const config=(id,level)=>{
    const m=agy.find(x=>x.id===id)
    return {configOptions:[{id:'model',currentValue:id,options:agy.map(x=>({value:x.id,name:x.name}))},
      ...(m.levels.length?[{id:'thought_level',options:m.levels.map(value=>({value})),currentValue:level}]:[])]}
  }
  const info={...config(agy[0].id,'medium'),models:{availableModels:['gemini-4-carbon-low','gemini-4-carbon-medium','gemini-4-carbon-high','planner'].map(modelId=>({modelId}))}}
  let current
  const calls=[]
  function change(key,value) {
    calls.push([key,value])
    if(key==='model')current=value
    return config(current,key==='model'?'medium':value)
  }
  return {info,change,calls}
}
test('the catalog uses selectable models and per-model levels only, without raw CLI metadata',()=>{
  assert.equal(codex.length,3)
  assert.ok(!JSON.stringify(catalog).includes('private text'))
  assert.equal(catalog.items[ultra].model,'gpt-6.3-astra')
  assert.equal(catalog.items[low].model,'gemini-4-carbon-low')
  assert.equal(catalog.items['agy/planner/-'].effort,null)
  assert.equal(catalog.items['codex-cli/no-level/-'].effort,null)
  assert.equal(catalog.families['codex-cli/gpt-6.3-astra'].initial,'astra')
  assert.equal(catalog.families['codex-cli/future-model'].initial,'codex-cli/future-model/medium')
  assert.deepEqual(codexEffort('ultra'),['-c','model_reasoning_effort="ultra"'])
  assert.deepEqual(codexEffort(null),[])
  for(const bad of ['--flag','../path','a b','a\nb',''])assert.throws(()=>choiceKey('agy',bad,'low'))
  assert.throws(()=>createCatalog([...codex,...codex]))
  assert.throws(()=>createCatalog([{...agy[0],levels:['high','high']}]))
})
test('agy reads every family and confirms the actual thought_level including fixed models',async()=>{
  const api=fakeAgy()
  assert.deepEqual(await agyGroups(api),[agy[0],{...agy[1],preferred:undefined}])
  assert.deepEqual(api.calls,[['model','gemini-4-carbon'],['model','planner']])
  const live=fakeAgy()
  assert.deepEqual(await configureAgy(live,catalog.items[low]),{requestModel:'gemini-4-carbon-low',requestEffort:'low',requestSource:'agy'})
  assert.deepEqual(live.calls,[['model','gemini-4-carbon'],['thought_level','low']])
  const fixed=fakeAgy()
  assert.equal((await configureAgy(fixed,catalog.items['agy/planner/-'])).requestEffort,null)
  assert.deepEqual(fixed.calls,[['model','planner']])
  const mismatch=fakeAgy()
  await assert.rejects(configureAgy({...mismatch,change:()=>mismatch.info},catalog.items[low]),/未确认/)
  const missing=fakeAgy()
  missing.info.models.availableModels.pop()
  await assert.rejects(agyGroups(missing),/未确认/)
})
test('a failed provider leaves the other source usable and never returns an error payload',async()=>{
  const data=await discoverCatalog({'codex-cli':async()=>{throw Error('PRIVATE')},agy:async()=>agy})
  assert.equal(data.statuses.agy.count,2)
  assert.ok(data.items[low])
  assert.ok(!data.items.astra)
  assert.ok(data.statuses['codex-cli'].error)
  assert.ok(!JSON.stringify(data).includes('PRIVATE'))
  const swapped=await discoverCatalog({'codex-cli':async()=>agy,agy:async()=>[]})
  assert.deepEqual(new Set(swapped.options.plan.map(key=>swapped.items[key].family)),new Set(['flash','pro','flash41']))
})
test('concurrent refreshes share a lookup and do not silently replace a missing model',async()=>{
  let reads=0,release
  const load=()=>{reads++;return reads===1?catalog:new Promise(r=>{release=r})}
  const state=createController({load})
  assert.equal(state.read(agent).loading,true)
  await state.whenReady()
  assert.equal(reads,1)
  assert.deepEqual((await state.sessionChange(agent,'remember',mixed)).selection,mixed)
  const a=state.reload(agent),b=state.reload(agent)
  await Promise.resolve()
  assert.equal(reads,2)
  await assert.rejects(state.sessionChange(agent,'remember',followSender))
  assert.throws(()=>state.savePreset({revision:0,name:'快速',selection:mixed}))
  release(createCatalog(codex))
  for(const r of await Promise.all([a,b])){
    assert.equal(r.loading,false)
    assert.deepEqual(r.selection,mixed)
    assert.equal(r.items[low],undefined)
    assert.ok(!r.options.plan.includes(low))
    assert.ok(r.options.review.includes(ultra))
  }
  await assert.rejects(state.sessionChange(agent,'remember',mixed),/不可用/)
  assert.equal(state.settings().revision,1)
  assert.deepEqual(state.current(agent.id),mixed)
})
test('the catalog and role validator authorize exact provider, model and effort combinations per role',()=>{
  const view=createCatalog([...codex,...agy],{},agent.model.current())
  const all=Object.keys(view.items)
  for(const role of ['understand','execute','plan','review']){
    assert.deepEqual(new Set(view.options[role]),new Set(all))
    for(const key of all){
      const route={...mixed,[role]:key}
      assert.deepEqual(checkedRoles(transportRoles(route),view),route)
    }
    for(const bad of ['agy/planner/high','codex-cli/future-model/max','agy/not-on-list/high','codex-cli/--foo/max']){
      assert.throws(()=>checkedRoles({...mixed,[role]:bad},view))
    }
  }
  assert.throws(()=>checkedRoles({...mixed,effort:'high'},view))
})
