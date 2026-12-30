import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { checkDesktopVersion } from '../src/daily-install.mjs'
import { apply } from '../plugin/orchestrator.mjs'

test('only tested Desktop releases may load the native profile',()=>{
  for (const version of ['0.3.0-rc.2','0.3.0-rc.3']) assert.doesNotThrow(()=>checkDesktopVersion(version))
  for (const version of ['0.3.0-rc.30','0.3.0','0.3.0-rc.1','']) assert.throws(()=>checkDesktopVersion(version),/未改动配置/)
})

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'dshx-profile-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {dir}
}

test('Desktop pins standard preset reads, rejects late substitutions and never admits other preset tools',()=>{
  const callbacks = {}
  const ctx = {
    on:(name,fn)=>{callbacks[name]=fn},
    workingDirectory:{get:()=>process.cwd()},
    tools:{get:(name,agent)=>agent?.presetTools[name],guard:fn=>{callbacks.guard=fn}},
    systemPrompt:{getContextOrder:()=>1,context:spec=>{callbacks.prompt=spec.text}}
  }
  apply(ctx,{desktop:true})
  assert.match(callbacks.prompt({}),/unique across the session/)
  for (const preset of ['standard','chat',undefined]) {
    const agent={
      options:{},session:{header:{origin:'subagent',cwd:process.cwd()}},
      ctx:{get:()=>({composedPreset:()=>preset}),tools:{restrict:({allow})=>{agent.allowed=allow}}},
      presetTools:Object.fromEntries(['read','read_image','glob','grep','write','bash','subagent'].map(name=>[name,{name}]))
    }
    callbacks['agent/created']({agent})
    const attempt=name=>callbacks.guard({agent,name,arguments:{file_path:'package.json'}})?.info.code
    assert.deepEqual(agent.allowed,preset==='standard'?['read','read_image','glob','grep']:[])
    assert.equal(attempt('read'),preset==='standard'?undefined:'READ_ONLY_CHILD')
    for(const tool of ['write','bash','subagent']) assert.equal(attempt(tool),'READ_ONLY_CHILD')
    agent.presetTools.read={name:'read'}
    assert.equal(attempt('read'),'READ_ONLY_CHILD')
  }
})

test('a running personal desktop session checks binding on tool, model and title calls',async t=>{
  const {dir}=fixture(t)
  const original=process.env
  const root=join(dir,'project')
  const target=join(dir,'unrelated')
  mkdirSync(root)
  mkdirSync(target)
  const config=join(dir,'binding.json')
  const bind=projects=>writeFileSync(config,JSON.stringify({version:1,projects}),{mode:0o600})
  bind([])
  process.env={...original,DSHX_COMPANY_CONFIG:config}
  t.after(()=>{process.env=original})
  const callbacks={}
  const agent={id:'personal',options:{},session:{header:{cwd:root}}}
  let current=root
  const catalog={complete:true,skills:[]}
  apply({
    get:key=>key==='skills' && {snapshot:async({scope,cwd})=>{
      assert.equal(scope,agent)
      assert.equal(cwd,current)
      return catalog
    }},
    on:(name,fn)=>{callbacks[name]=fn},agents:{get:id=>id===agent.id?agent:undefined},
    tools:{guard:fn=>{callbacks.guard=fn}},workingDirectory:{get:()=>current},
    systemPrompt:{getContextOrder:()=>1,context:()=>{}}
  },{desktop:true})
  callbacks['agent/created']({agent})
  const calls=[]
  async function request(purpose) {
    const events=[]
    for await(const event of callbacks['llm/stream']({sessionId:agent.id,purpose},async function*(){
      calls.push('sent')
      yield {type:'fixture'}
    })) events.push(event)
    return events.at(-1)
  }
  assert.equal((await request()).type,'fixture')
  const project={root,workspaceId:'w',identity:'id',policy:'p',readerId:'r',bin:join(dir,'demo')}
  // A desktop fixture can finish the llm/stream middleware without calling
  // next. The pre-step check must therefore work independently on every turn.
  await assert.rejects(callbacks['agent/pre-step']({agent},async()=>{
    bind([project])
    return {kind:'enter',messages:[]}
  }),/通道已变化/)
  await assert.rejects(callbacks['agent/pre-step']({agent},()=>assert.fail('unexpected dispatch')),/通道已变化/)
  for(const purpose of [undefined,'title']) assert.equal((await request(purpose)).reason.failure.code,'INVALID_REQUEST')
  assert.equal(callbacks.guard({agent,name:'bash'}).info.code,'PROJECT_CHANGED')
  bind([{...project,root:target}])
  current=target
  assert.equal((await request()).reason.failure.code,'INVALID_REQUEST')
  assert.equal(calls.length,1)
  current=root
  const path=join(target,'SKILL.md')
  writeFileSync(path,'test fixture')
  catalog.skills=[{path}]
  await assert.rejects(callbacks['agent/pre-step']({agent},async()=>({kind:'enter'})),/个人技能目录/)
  for (const purpose of [undefined,'title']) assert.equal((await request(purpose)).reason.failure.code,'INVALID_REQUEST')
  catalog.skills=[]
  catalog.complete=false
  assert.equal((await request()).reason.failure.code,'INVALID_REQUEST')
  assert.equal(calls.length,1)
  catalog.complete=true
  assert.equal((await request()).type,'fixture')
  assert.equal(calls.length,2)
})

