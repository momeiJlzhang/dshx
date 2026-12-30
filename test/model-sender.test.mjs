import test from 'node:test'
import assert from 'node:assert/strict'
import { createController } from '../plugin/role-controls/host.mjs'
import { senderRoute } from '../src/model-catalog.mjs'
import { checkedRoles, followSender } from '../src/roles.mjs'

const flash={provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'low'}
const pro={provider:'deepseek-official',model:'deepseek-v4-pro',reasoningEffort:'max'}
function session(id,settings) {
  const services={
    agentPresets:{composedPreset:()=>'dshx'},
    agentDefaultModel:{currentSelection:()=>settings.default},
    llm:settings.info?{resolveModelInfo:(...args)=>settings.info(...args)}:undefined
  }
  return {id,session:{header:{cwd:'/'}},ctx:{get:key=>services[key]},
    model:{recordedSelection:()=>settings.recorded,current:()=>settings.current,select:assert.fail}}
}
test('follow the recorded selection before the native default and current model, without writing any of them',async()=>{
  const state=createController()
  const settings={recorded:flash,default:pro,current:{...pro,reasoningEffort:'off'}}
  const a=session('a',settings),b=session('b',settings)
  assert.deepEqual(state.read(a).selection,{understand:'sender',plan:'sender',execute:'sender',review:'sender'})
  assert.deepEqual(state.read(b).selection,followSender)
  assert.deepEqual((await state.resolve(a)).sender,flash)
  const pinned={...followSender,plan:'flash/high'}
  await state.sessionChange(a,'remember',pinned)
  settings.recorded=undefined
  const view=state.read(a)
  assert.deepEqual(view.selection,pinned)
  assert.equal(view.items.sender.model,pro.model)
  assert.equal(view.items.sender.effort,pro.reasoningEffort)
  assert.equal(view.items[pinned.plan].effort,'high')
  assert.deepEqual(state.read(b).selection,followSender)
  settings.default=null
  assert.deepEqual((await state.resolve(a)).sender,settings.current)
})
test('only an omitted depth uses the advertised default and missing metadata drops the sender',async()=>{
  const state=createController()
  const calls=[]
  const settings={recorded:{...flash,reasoningEffort:undefined},default:pro,
    info:(...args)=>{calls.push(args);return {reasoning:{defaultEffort:'low'}}}}
  const a=session('a',settings)
  const view=await state.resolve(a)
  assert.deepEqual(view.sender,flash)
  assert.deepEqual(calls,['deepseek-v4-flash','deepseek-v4-pro','deepseek-flash'].map(id=>[flash.provider,id]))
  assert.deepEqual((await state.sessionChange(a,'remember',followSender)).selection,followSender)
  settings.recorded=pro
  assert.equal((await state.resolve(a)).items.sender,undefined)
  settings.recorded={...flash,reasoningEffort:undefined}
  for(const info of [()=>{throw Error('unavailable')},()=>({})]){
    settings.info=info
    assert.equal((await state.resolve(a)).items.sender,undefined)
    await assert.rejects(state.sessionChange(a,'remember',followSender),/不可用/)
  }
})
test('the sender snapshot strips private fields, accepts a configured custom route and rejects malformed choices without fallback',async()=>{
  const state=createController()
  const settings={recorded:{...flash,project:'/private-project',transcript:'synthetic context'}}
  const a=session('a',settings)
  const view=await state.resolve(a)
  assert.deepEqual(senderRoute(settings.recorded),flash)
  assert.deepEqual(view.sender,flash)
  assert.doesNotMatch(JSON.stringify(state.read(a)),/private-project|synthetic context/)
  const custom={provider:'arkcli-agent-plan',model:'custom-v4.1:flash',reasoningEffort:'high'}
  assert.deepEqual(senderRoute({...custom,project:'/private-project',token:'synthetic'}),custom)
  settings.recorded.reasoningEffort='max'
  assert.equal(view.items.sender.effort,'low')
  assert.equal(state.read(a).items.sender.effort,'max')
  for(const bad of [{model:'unknown'},{provider:'bad provider'},{provider:'../external'},
    {model:'unsafe model'},{model:'bad_identifier'},{reasoningEffort:'invalid'}]) {
    settings.recorded={...flash,...bad}
    settings.default=pro
    assert.equal(senderRoute(settings.recorded),undefined)
    assert.equal((await state.resolve(a)).items.sender,undefined)
    await assert.rejects(state.sessionChange(a,'remember',followSender),/不可用/)
  }
  assert.equal(state.settings().revision,0)
})
test('fixed and following dimensions stay independent across sender changes and account providers',async()=>{
  const state=createController()
  const settings={recorded:flash}
  const a=session('a',settings)
  const route={understand:'sender/low',plan:'pro/max',execute:'flash/off',review:'flash41/sender'}
  await state.sessionChange(a,'remember',route)
  for(const sender of [flash,pro,{...pro,provider:'deepseek-account',reasoningEffort:'off'}]){
    settings.recorded=sender
    const view=await state.resolve(a)
    assert.deepEqual(state.read(a).selection,route)
    const keys=checkedRoles(route,view)
    const selected=Object.values(keys).map(key=>view.items[key])
    assert.deepEqual(selected.map(i=>[i.model,i.effort,i.provider]),[
      [sender.model,'low',sender.provider],[pro.model,'max',pro.provider],
      ['deepseek-v4-flash','off',flash.provider],[flash.model,sender.reasoningEffort,flash.provider]
    ])
    const current=view.items.sender
    assert.deepEqual([current.model,current.effort,current.provider],[sender.model,sender.reasoningEffort,sender.provider])
  }
  for(const plan of ['sender/no','pro/xhigh','pro/max/foo','whatever/max','__proto__/off','sender/sender']){
    await assert.rejects(state.sessionChange(a,'remember',{...route,plan}))
  }
  assert.deepEqual(state.current(a.id),route)
})
test('each DSH route only offers advertised depths and a later unsupported depth invalidates a remembered choice',async()=>{
  const settings={recorded:flash,info:async(provider,model)=>({reasoning:{defaultEffort:'low',
    efforts:(model===pro.model?['off','low']:['off','low','high','max','unknown']).map(id=>({id}))}})}
  const state=createController()
  const a=session('a',settings)
  const view=await state.resolve(a)
  assert.deepEqual(view.families.pro.options,['pro/sender','pro/off','pro/low'])
  assert.deepEqual(view.families.sender.options,['sender','sender/off','sender/low','sender/high','sender/max'])
  await assert.rejects(state.sessionChange(a,'remember',{...followSender,plan:'pro/max'}),/不可用/)
  await state.sessionChange(a,'remember',{...followSender,plan:'pro/sender'})
  settings.recorded={...flash,reasoningEffort:'max'}
  const next=await state.resolve(a)
  assert.equal(next.items['pro/sender'],undefined)
  assert.throws(()=>checkedRoles(state.current(a.id),next),/不可用/)
})
