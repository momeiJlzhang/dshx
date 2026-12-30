import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { followSender,presetDefaults } from '../src/roles.mjs'
import { codexGroups,createCatalog } from '../src/model-catalog.mjs'
import { createController,contribution } from '../plugin/role-controls/host.mjs'

const groups=[
  ...codexGroups({models:[
    {slug:'gpt-6.3-astra',visibility:'list',supported_reasoning_levels:[{effort:'high'},{effort:'max'}]},
    {slug:'gpt-6.2-astra',visibility:'list',supported_reasoning_levels:[{effort:'high'}]}
  ]}),
  {id:'critic',source:'agy',levels:['low','high']}
]
const load=async()=>createCatalog(groups)
const mixed={understand:'flash/low',plan:'astra',execute:'pro/max',review:'agy/critic/low'}
function agent(id,preset='dshx',metadata={}) {
  return {id,session:{header:{cwd:'/private-project',...metadata}},
    model:{current:()=>({provider:'deepseek-official',model:'deepseek-v4-pro',reasoningEffort:'high'})},
    ctx:{get:key=>key==='agentPresets'?{composedPreset:()=>preset}:undefined}}
}
test('host and client advertise matching session and settings methods with bounded session identifiers',async()=>{
  let extension,client
  runInNewContext(readFileSync(new URL('../plugin/role-controls/client.js',import.meta.url),'utf8'),
    {window:{__ModuleLoader__:{load:x=>{extension=x.factory(()=>({}))}}}})
  await extension.apply({inject(){},remote:{$mount:async spec=>{client=spec}}})
  const sessions=['read','reload','toggle','remember','inherit']
  const global=['settings','configure','refreshSources','savePreset']
  for(const spec of [contribution,client]){
    assert.deepEqual(Array.from(spec.descriptors,d=>d.method).sort(),[...sessions,...global].sort())
    for(const method of sessions){
      const entry=spec.descriptors.find(d=>d.method===method)
      assert.equal(entry.scope.wire,'agentId')
      const decode=entry.parameters[0].codec.create().parse
      assert.equal(decode('a'),'a')
      for(const bad of ['',5,null,'a'.repeat(257)])assert.throws(()=>decode(bad))
    }
    for(const method of global)assert.equal(spec.descriptors.find(d=>d.method===method).scope,undefined)
  }
})
test('the daily panel shows the scope of each role even when the same model serves several roles',async()=>{
  const state=createController({load}),a=agent('a')
  await state.whenReady()
  assert.equal(state.settings().global,true)
  for(const selection of [mixed,{...mixed,plan:'6.2'},presetDefaults.快速,followSender]){
    const info=await state.sessionChange(a,'remember',selection)
    assert.deepEqual(info.selection,selection)
    assert.deepEqual(info.publicRoles,['plan','review'])
    assert.match(info.publicNotice,/本轮通用问题.*连续代码或文档区段.*结果片段与本地检查摘要.*不能直接访问原始文件、会话、工具或测试环境/)
    assert.equal(info.sourceNames.agy,'agy')
    assert.equal(info.modelLabels['flash/low'],'DeepSeek V4 Flash · DSH 内置')
    assert.equal(info.modelLabels.astra,'6.3 Astra · Codex CLI')
    assert.equal(info.modelLabels['6.2'],'6.2 Astra · Codex CLI')
    for(const [role,ids] of Object.entries(info.options)){
      assert.ok(ids.includes(selection[role]))
      const expected=['dsh','agy','codex-cli']
      assert.deepEqual(new Set(ids.map(id=>info.sources[id])),new Set(expected))
    }
    assert.doesNotMatch(JSON.stringify(info),/private-project/)
  }
})
test('ineligible conversations cannot see, reload or edit the controls',async()=>{
  const state=createController()
  for(const user of [agent('a','other'),agent('a','standard',{origin:'subagent'}),
    agent('a','dshx',{isSeeded:true}),agent('a','dshx',{delegationDepth:1}),agent('')]){
    assert.equal(state.read(user),null)
    assert.equal(await state.reload(user),null)
    await assert.rejects(state.sessionChange(user,'remember',mixed))
    await assert.rejects(state.sessionChange(user,'toggle',true))
  }
  assert.equal(state.settings().revision,0)
  assert.equal(state.read(agent('a','standard')).on,false)
  assert.equal(state.read(agent('a')).on,true)
})
test('remember only accepts four choice strings and checks availability before changing the session',async()=>{
  const state=createController({load}),a=agent('a')
  await state.whenReady()
  const decode=contribution.descriptors.find(d=>d.method==='remember').parameters[1].codec.create().parse
  assert.deepEqual(decode(mixed),mixed)
  for(const bad of [{...mixed,plan:'codex-cli/private/'},{...mixed,review:'agy/bad name/low'},
    {...mixed,plan:['astra']},{...mixed,prompt:'private'},{...mixed,review:'other'},{}]){
    assert.throws(()=>decode(bad))
    await assert.rejects(state.sessionChange(a,'remember',bad))
  }
  await assert.rejects(state.sessionChange(a,'remember',{...mixed,review:'agy/critic/max'}),/不可用/)
  assert.equal(state.settings().revision,0)
  assert.deepEqual(state.current(a.id),followSender)
})
test('external models and exact depths persist for each role in sessions, defaults and named presets',async()=>{
  const state=createController({load}),a=agent('a')
  await state.whenReady()
  for(const role of ['understand','execute','plan','review']){
    for(const key of ['astra','6.2','codex-cli/gpt-6.3-astra/max','agy/critic/low']){
      const selection={...mixed,[role]:key}
      assert.deepEqual((await state.sessionChange(a,'remember',selection)).selection,selection)
      assert.deepEqual(state.configure({key:'selection',value:selection,revision:state.settings().revision}).selection,selection)
      assert.deepEqual(state.savePreset({name:'均衡',selection,revision:state.presets().revision}).values.均衡,selection)
    }
  }
  assert.equal(state.presets().revision,16)
  assert.deepEqual(state.read(a).selection,state.settings().selection)
})
test('external understanding and execution require a usable Sender for private work',async()=>{
  const state=createController({load}),a=agent('a')
  await state.whenReady()
  a.model.current=()=>({provider:'bad provider',model:'private',reasoningEffort:'high'})
  for(const role of ['understand','execute'])
    await assert.rejects(state.sessionChange(a,'remember',{...mixed,[role]:'astra'}),/发送框/)
  assert.deepEqual(state.read(a).selection,followSender)
  await state.sessionChange(a,'remember',mixed)
})
test('a turn starting while model metadata is loading prevents the pending save from being committed',async()=>{
  let release
  const pending=new Promise(resolve=>{release=resolve})
  const boundary={openTurnStartSeq:null}
  const state=createController({agents:{turnBoundaryOf:()=>boundary}})
  const a=agent('a'),get=a.ctx.get
  a.ctx.get=key=>key==='llm'?{resolveModelInfo:()=>pending}:get(key)
  const change=state.sessionChange(a,'remember',presetDefaults.快速)
  boundary.openTurnStartSeq=1
  release({reasoning:{defaultEffort:'low'}})
  await assert.rejects(change,/会话状态已变化/)
  assert.equal(state.read(a).busy,true)
  assert.deepEqual(state.read(a).selection,followSender)
  assert.equal(state.settings().revision,0)
})
