import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,realpathSync,rmSync,statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { apply as applyPolicy } from '../plugin/orchestrator.mjs'
import { preferences,scheduler,allSources } from '../plugin/role-controls/preferences.mjs'
import { createController,contribution } from '../plugin/role-controls/host.mjs'
import { followSender } from '../src/roles.mjs'
import { discoverCatalog } from '../src/model-discovery.mjs'

const lead=(id,preset='standard',header={})=>({
  id,session:{header:{createdAt:1,...header},boundary:{lastTurn:1,openTurnStartSeq:null}},
  ctx:{get:key=>key==='agentPresets'?{composedPreset:()=>preset}:undefined},
  model:{current:()=>({model:'deepseek-v4-pro',provider:'deepseek-official',reasoningEffort:'max'})}
})
const registry=(...list)=>({turnBoundaryOf:s=>s.boundary,get:id=>list.find(a=>a.id===id)})
const globalChoice={...followSender,plan:'sender/low',execute:'pro/sender'}
const manual={...followSender,plan:'pro/max',execute:'flash/off'}
const disabled={'codex-cli':false,agy:false}

test('desktop switches and model choices are private, durable, bounded and revision checked',t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'scheduler-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'prefs','scheduler.json')
  const a=preferences(file),b=preferences(file)
  assert.deepEqual(a.get(),{enabled:true,defaultOn:false,revision:0,since:0,selection:followSender,sources:allSources})
  a.edit({key:'selection',value:globalChoice,revision:0})
  assert.throws(()=>b.edit({key:'enabled',value:false,revision:0}),/设置已变化/)
  assert.deepEqual(b.get(),a.get())
  for(const [key,value] of [['enabled','true'],['selection',{...manual,execute:'codex-cli/../bad/low'}],
    ['sources',{...allSources,other:true}],['sources',{}],['sources',{...allSources,agy:1}],['prompt','abc']])
    assert.throws(()=>a.edit({key,value,revision:1}))
  assert.throws(()=>a.edit({key:'defaultOn',value:true,revision:1,prompt:'abc'}))
  a.edit({key:'sources',value:disabled,revision:1})
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.deepEqual(JSON.parse(readFileSync(file)),a.get())
  assert.deepEqual(preferences(file).get(),a.get())
})

test('new and blank standard conversations respect the default, explicit toggles stay local',()=>{
  const store=preferences(),old=lead('a'),fresh=lead('b'),blank=lead('c')
  blank.session.boundary.lastTurn=0
  const gate=scheduler(store,registry(old,fresh,blank))
  assert.equal(gate.mode(old),false)
  assert.equal(gate.mode(lead('legacy','dshx')),true)
  for(const excluded of [lead('x','other'),lead('y','standard',{isSeeded:true}),lead('z','standard',{origin:'subagent'})]){
    assert.equal(gate.eligible(excluded),false)
    assert.throws(()=>gate.toggle(excluded,true))
  }
  store.edit({key:'defaultOn',value:true,revision:0})
  fresh.session.header.createdAt=store.get().since
  assert.equal(gate.mode(old),false)
  assert.equal(gate.mode(fresh),true)
  assert.equal(gate.mode(blank),true)
  blank.session.boundary.lastTurn=1
  assert.equal(gate.mode(blank),true)
  const firstTurn=lead(blank.id)
  firstTurn.session.boundary.openTurnStartSeq=1
  assert.equal(gate.policy(firstTurn),true)
  assert.equal(gate.toggle(fresh,false),false)
  assert.equal(gate.toggle(old,true),true)
  assert.equal(gate.mode(fresh),false)
  assert.equal(gate.mode(old),true)
  assert.equal(scheduler(store,registry()).mode(old),false)
  store.edit({key:'enabled',value:false,revision:1})
  assert.equal(gate.mode(old),false)
  assert.equal(gate.mode(lead('legacy','dshx')),false)
})

test('a running turn and its read-only delegates keep their policy when global preferences change',()=>{
  const a=lead('a'),store=preferences(),gate=scheduler(store,registry(a))
  const child=lead('worker','standard',{origin:'subagent',parentSession:a.id,delegationDepth:1})
  gate.toggle(a,true)
  a.session.boundary.openTurnStartSeq=3
  assert.equal(gate.policy(a),true)
  assert.throws(()=>gate.toggle(a,false))
  store.edit({key:'enabled',value:false,revision:0})
  assert.equal(gate.policy(a),true)
  assert.equal(gate.policy(child),true)
  a.session.boundary.openTurnStartSeq=null
  assert.equal(gate.policy(a),false)
  assert.equal(gate.policy(child),true)
  a.session.boundary.openTurnStartSeq=11
  assert.equal(gate.policy(a),false)
  store.edit({key:'enabled',value:true,revision:1})
  assert.equal(gate.policy(a),false)
  a.session.boundary.openTurnStartSeq=20
  assert.equal(gate.policy(a),true)
})

test('a standard session toggles both live tool rules and the prompt without changing the preset',()=>{
  const a=lead('a'),other=lead('b')
  a.options=other.options={}
  const agents=registry(a,other),gate=scheduler(preferences(),agents)
  let prompt,guard
  applyPolicy({
    agents,on(){},workingDirectory:{get:()=>undefined},
    tools:{guard(fn){guard=fn}},
    systemPrompt:{getContextOrder:()=>1,context(spec){prompt=spec.text}}
  },{daily:true,desktop:true,standardGate:gate.policy})
  const check=(agent,on)=>{
    assert.equal(prompt({agent}).includes('independent read-only work'),on)
    assert.equal(guard({agent,name:'subagent_codex'})?.info.code,on?'UNSUPPORTED_DISPATCH':undefined)
    assert.equal(agent.ctx.get('agentPresets').composedPreset(),'standard')
  }
  check(a,false)
  gate.toggle(a,true)
  check(a,true)
  check(other,false)
  gate.toggle(a,false)
  check(a,false)
})

test('native settings and the two-part Sender control register only their intended actions',async()=>{
  const a=lead('a'),day=createController()
  const source=readFileSync(new URL('../plugin/role-controls/client.js',import.meta.url),'utf8')
  async function mount(controller){
    const slots=new Map()
    let extension
    const react={createElement:(type,props,...children)=>({type,props,children}),useRef:()=>({}),useEffect(){}}
    runInNewContext(source,{window:{__ModuleLoader__:{load:x=>{extension=x.factory(()=>react)}}}})
    const ctx={remote:{$mount:async()=>{}},inject:(_,fn)=>fn(ctx),slots:{inject:(_,fn)=>fn(),
      register:(slot,component)=>slots.set(slot.name,{slot,component})}}
    ctx.remote.dshxRoles={settings:async()=>({ok:true,value:controller.settings()})}
    await extension.apply(ctx)
    await new Promise(resolve=>setImmediate(resolve))
    return {slots,react}
  }
  const {slots,react}=await mount(day)
  assert.equal(slots.get('settings.section').slot.label(),'插件')
  assert.equal(slots.get('plugins.item').slot.label(),'DSHX 智能调度')
  assert.equal(slots.get('plugins.item.control').slot.key,slots.get('plugins.item').slot.id)
  const binding={id:a.id,toggle:async value=>({ok:true,value:await day.sessionChange(a,'toggle',value)})}
  const view=()=>{
    const states=[day.read(a),false,false,'']
    react.useState=()=>[states.shift(),()=>{}]
    const button=slots.get('conversation.input.left').component({binding})
    return button.type(button.props).children[0].children
  }
  const [off,hidden]=view()
  assert.equal(off.props['aria-label'],'调度外部模型 OFF')
  assert.equal(off.children[1].children[0],'调度外部模型')
  assert.equal(off.children[2].children[0],'OFF')
  assert.equal(hidden,false)
  await off.props.onClick()
  const [on,arrow]=view()
  assert.equal(on.props['aria-label'],'调度外部模型 ON')
  assert.equal(on.children[1].children[0],'调度外部模型')
  assert.equal(on.children[2].children[0],'ON')
  assert.equal(arrow.props['aria-haspopup'],'dialog')
  await on.props.onClick()
  assert.equal(day.read(a).on,false)
  assert.doesNotMatch(source,/打开隔离实验|仅隔离实验|测试连接|\.dshxRoles\.save\(/)
})

test('session save and reset are independent from global defaults and reject in-flight edits',async()=>{
  const a=lead('a'),b=lead('b')
  const day=createController({agents:registry(a,b)})
  assert.equal(day.settings().defaultOn,false)
  assert.equal(day.read(a).on,false)
  await assert.rejects(day.sessionChange(a,'remember',manual))
  day.configure({key:'selection',value:globalChoice,revision:0})
  for(const user of [a,b])assert.equal((await day.sessionChange(user,'toggle',true)).on,true)
  const saved=await day.sessionChange(a,'remember',manual)
  assert.equal(saved.overridden,true)
  assert.deepEqual(saved.selection,manual)
  assert.deepEqual(day.settings().selection,globalChoice)
  assert.deepEqual(day.read(b).selection,globalChoice)
  day.configure({key:'selection',value:followSender,revision:day.settings().revision})
  assert.deepEqual(day.read(b).selection,followSender)
  assert.deepEqual(day.read(a).selection,manual)
  await day.sessionChange(a,'toggle',false)
  assert.equal(day.read(b).on,true)
  await day.sessionChange(a,'toggle',true)
  assert.deepEqual(day.read(a).selection,manual)
  const reset=await day.sessionChange(a,'inherit')
  assert.deepEqual(reset.selection,followSender)
  assert.equal(reset.overridden,false)
  a.session.boundary.openTurnStartSeq=33
  await assert.rejects(day.sessionChange(a,'remember',manual),/任务结束/)
  assert.equal(day.save,undefined)
  assert.ok(!contribution.descriptors.some(d=>d.method==='save'))
  for (const entry of contribution.descriptors)
    assert.equal(entry.scope?.wire,['settings','configure','refreshSources','savePreset'].includes(entry.method)?undefined:'agentId')
})

test('disabled sources are not queried or available for selection, including when an older discovery finishes late',async()=>{
  const hits=[],a=lead('a')
  let release
  const slow=new Promise(r=>{release=r})
  const providers=Object.fromEntries(Object.keys(allSources).map(source=>[source,async()=>{
    hits.push(source)
    await slow
    return [{id:'sample',source,name:'test',levels:['high']}]
  }]))
  const load=(_,ms,allowed)=>discoverCatalog(providers,ms,allowed)
  const day=createController({load})
  const first=day.whenReady()
  await Promise.resolve()
  day.configure({key:'sources',value:disabled,revision:0})
  await day.whenReady()
  release()
  await first
  await day.refreshSources()
  assert.deepEqual(hits.sort(),['agy','codex-cli'])
  assert.equal(day.settings().statuses.agy.disabled,true)
  assert.equal(day.settings().statuses['codex-cli'].disabled,true)
  await day.sessionChange(a,'toggle',true)
  const invalid={...manual,plan:'agy/sample/high'}
  assert.throws(()=>day.configure({key:'selection',value:invalid,revision:1}))
  await assert.rejects(day.sessionChange(a,'remember',invalid),/不可用/)
  await day.sessionChange(a,'remember',manual)
  day.configure({key:'enabled',value:false,revision:day.settings().revision})
  assert.equal(day.read(a),null)
  await assert.rejects(day.sessionChange(a,'remember',manual))
  await day.refreshSources()
  assert.equal(hits.length,2)
})

test('all four roles survive global save, session handoff and disabled-source checks',async()=>{
  const loaders=Object.fromEntries(Object.keys(allSources).map(source=>[source,async()=>[
    {id:'sample',name:'Sample',source,levels:['low','high']}
  ]]))
  const a=lead('a')
  const day=createController({load:(_,ms,flags)=>discoverCatalog(loaders,ms,flags)})
  await day.whenReady()
  const route={understand:'codex-cli/sample/low',plan:'agy/sample/high',execute:'agy/sample/low',review:'codex-cli/sample/high'}
  day.configure({key:'selection',value:route,revision:0})
  const enabled=await day.sessionChange(a,'toggle',true)
  assert.deepEqual(enabled.selection,route)
  for(const role of Object.keys(route)) {
    assert.ok(enabled.options[role].includes('sender'))
    for(const key of Object.values(route))assert.ok(enabled.options[role].includes(key))
  }
  const override={...route,understand:route.execute,execute:route.understand}
  await day.sessionChange(a,'remember',override)
  assert.deepEqual(day.settings().selection,route)
  assert.deepEqual(day.read(a).selection,override)
  day.configure({key:'sources',value:{...allSources,agy:false},revision:day.settings().revision})
  await day.whenReady()
  await assert.rejects(day.sessionChange(a,'remember',{...manual,plan:route.plan}),/不可用/)
  await assert.rejects(day.sessionChange(a,'remember',{...manual,execute:route.execute}),/不可用/)
  await assert.rejects(day.sessionChange(a,'remember',{...manual,understand:route.execute}),/不可用/)
})

test('manual activation restores the applied four routes across restarts without enabling a new session or copying its data',async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'scheduler-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'scheduler.json')
  const a=lead('private-session-one'),b=lead('private-session-two'),c=lead('private-session-three')
  const route={understand:'flash/high',plan:'codex-cli/gpt-6.3-astra/max',execute:'flash/high',review:'codex-cli/gpt-6.3-astra/max'}
  const loaders={'codex-cli':async()=>[{id:'gpt-6.3-astra',source:'codex-cli',levels:['max','low']}],agy:async()=>[]}
  const start=async()=>{
    const state=createController({load:(_,ms,flags)=>discoverCatalog(loaders,ms,flags),store:preferences(file),agents:registry(a,b,c)})
    await state.whenReady()
    return state
  }
  const day=await start()
  const global=day.settings().selection
  for(const agent of [a,b])await day.sessionChange(agent,'toggle',true)
  day.receipts.set(a.id,{question:'never-save-this'})
  await day.sessionChange(a,'remember',route)
  await day.sessionChange(a,'remember',route)
  assert.equal(day.settings().revision,1)
  assert.deepEqual(day.read(b).selection,global)
  day.savePreset({name:'均衡',revision:0,selection:manual})
  const text=readFileSync(file,'utf8')
  assert.doesNotMatch(text,/private-session|never-save-this|cwd|chat|tools/)
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.deepEqual(JSON.parse(text).lastSelection,route)
  assert.throws(()=>preferences(file).remember({...route,prompt:'invalid'}))
  const reboot=await start()
  assert.deepEqual(reboot.settings().selection,global)
  assert.equal(reboot.settings().defaultOn,false)
  assert.equal(reboot.read(c).on,false)
  assert.deepEqual(reboot.read(c).nextSelection,route)
  assert.deepEqual((await reboot.sessionChange(c,'toggle',true)).selection,route)
  await reboot.sessionChange(c,'toggle',false)
  assert.deepEqual((await reboot.sessionChange(c,'toggle',true)).selection,route)
  await reboot.sessionChange(c,'inherit')
  assert.equal(preferences(file).get().lastSelection,undefined)
  assert.deepEqual((await (await start()).sessionChange(a,'toggle',true)).selection,global)
  await reboot.sessionChange(c,'remember',route)
  reboot.configure({key:'selection',value:globalChoice,revision:reboot.settings().revision})
  assert.deepEqual(reboot.read(c).selection,route)
  assert.deepEqual((await (await start()).sessionChange(b,'toggle',true)).selection,globalChoice)
})

test('auto-start uses explicit defaults even when the last manual selection uses a different model',async()=>{
  const store=preferences()
  store.remember(manual)
  store.edit({key:'defaultOn',value:true,revision:1})
  const a=lead('a','standard',{createdAt:Date.now()+1000})
  const day=createController({store,agents:registry(a)})
  assert.equal(day.read(a).on,true)
  assert.deepEqual(day.read(a).selection,followSender)
  await day.sessionChange(a,'toggle',false)
  assert.deepEqual((await day.sessionChange(a,'toggle',true)).selection,manual)
})

test('enabling a remembered route retries a failed catalog read but never enables a disabled source',async()=>{
  const store=preferences()
  const route={...manual,plan:'codex-cli/gpt-6.3-astra/max',review:'astra'}
  store.remember(route)
  store.edit({key:'sources',value:{'codex-cli':true,agy:false},revision:store.get().revision})
  const a=lead('a')
  let reads=0
  const loaders={'codex-cli':async()=>{
    if(++reads===1)throw Error('offline')
    return [{id:'gpt-6.3-astra',source:'codex-cli',levels:['high','max']}]
  },agy:assert.fail}
  const state=createController({load:(_,ms,flags)=>discoverCatalog(loaders,ms,flags),store,agents:registry(a)})
  await state.whenReady()
  assert.equal(state.settings().statuses['codex-cli'].count,0)
  await state.sessionChange(a,'toggle',true)
  await state.whenReady()
  assert.equal(reads,2)
  assert.deepEqual(state.read(a).selection,route)
  assert.equal(state.read(a).items[route.plan].effort,'max')
  await state.sessionChange(a,'toggle',false)
  state.configure({key:'sources',value:disabled,revision:state.settings().revision})
  await state.whenReady()
  await state.sessionChange(a,'toggle',true)
  assert.equal(reads,2)
  assert.deepEqual(state.read(a).selection,route)
  assert.equal(state.read(a).items[route.plan],undefined)
})

test('DSHX opens with the remembered selection, honors OFF, and does not reroute another open conversation',async()=>{
  const a=lead('a','dshx'),b=lead('b','dshx'),c=lead('c','dshx'),store=preferences()
  store.remember(manual)
  const day=createController({store,agents:registry(a,b,c)})
  assert.equal(day.read(a).on,true)
  assert.deepEqual(day.read(a).selection,manual)
  assert.deepEqual(day.read(b).selection,manual)
  await day.sessionChange(a,'remember',globalChoice)
  assert.deepEqual(day.read(b).selection,manual)
  assert.deepEqual(day.read(c).selection,globalChoice)
  assert.equal((await day.sessionChange(c,'toggle',false)).on,false)
  assert.equal(day.read(c).on,false)
  assert.equal((await day.sessionChange(b,'inherit')).overridden,false)
  assert.deepEqual(day.read(b).selection,followSender)
  assert.deepEqual(day.read(a).selection,globalChoice)
})
