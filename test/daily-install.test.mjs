import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { dailyInstall } from '../src/daily-install.mjs'
import { dailyPreset,previousDescription,fixedDescription,previewDescription } from '../src/daily-preset.mjs'
import { installation } from '../src/runtime.mjs'
import { apply } from '../plugin/orchestrator.mjs'

const yaml=createRequire(installation().bin)('yaml')
const initial='# Native settings\n- id: permission\n  config: { policy: ask }\n- id: ui-chat\n  config: { mode: standard }\n- insert:\n    - id: subagent-codex\n      name: local-plugin\n'
function fixture(t,content=initial) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'daily-')))
  t.after(()=>rmSync(home,{force:true,recursive:true}))
  const profile=join(home,'.dsh/profiles/desktop')
  mkdirSync(profile,{recursive:true,mode:0o700})
  const file=join(profile,'cordis.patch.yml')
  const save=body=>writeFileSync(file,body,{mode:0o600})
  save(content)
  const raw=()=>readFileSync(file,'utf8')
  return {home,file,raw,save,rows:()=>yaml.parse(raw()),run:action=>dailyInstall(action,{home})}
}

test('opt-in install preserves all previous settings, works from a private snapshot, and reverses byte for byte',async t=>{
  const {home,file,raw,rows,run}=fixture(t)
  assert.equal(run('status').status,'absent')
  assert.ok(!existsSync(join(home,'.dsh/dshx-daily')))
  const {backup,changed}=run('install')
  assert.ok(changed)
  assert.equal(readFileSync(backup,'utf8'),initial)
  assert.ok(raw().startsWith(initial))
  assert.deepEqual(rows().slice(0,-1),yaml.parse(initial))
  const entry=rows().at(-1).insert[0]
  const plugin=entry.config.plugins.at(-1)
  assert.ok(plugin.name.startsWith(join(home,'.dsh/dshx-daily/')))
  assert.equal((await import(pathToFileURL(plugin.name))).name,'orchestrator')
  assert.deepEqual(rows().at(-1),dailyPreset(plugin.name))
  assert.deepEqual(plugin.config,{desktop:true,daily:true})
  assert.ok(!raw().includes('desktop-company') && !raw().includes('fixture'))
  for (const path of [file,backup,plugin.name]) assert.equal(statSync(path).mode&0o777,0o600)
  const id=statSync(file).ino
  assert.equal(run('install').changed,false)
  assert.equal(run('status').status,'installed')
  assert.equal(statSync(file).ino,id)
  assert.equal(run('remove').changed,true)
  assert.equal(raw(),initial)
  assert.equal(run('remove').changed,false)
  assert.equal(run('install').changed,true)
})

test('a legacy preset upgrades in place with a separate rollback copy and a complete standalone runtime',async t=>{
  const {raw,save,run,rows,home}=fixture(t)
  const base=join(home,'.dsh/dshx-daily'),backup=join(base,'backups')
  const old=join(base,'a'.repeat(64),'plugin/orchestrator.mjs')
  const legacy={insert:[dailyPreset(old).insert[0]]}
  legacy.insert[0].config.description=previousDescription
  const prior=initial+yaml.stringify([legacy])
  mkdirSync(backup,{recursive:true,mode:0o700})
  writeFileSync(join(backup,createHash('sha256').update(prior).digest('hex')+'.yml'),initial,{mode:0o600})
  save(prior)
  assert.equal(run('status').status,'older')
  const result=run('install')
  assert.equal(result.changed,true)
  assert.equal(readFileSync(result.backup,'utf8'),prior)
  assert.equal(run('install').changed,false)
  const [preset,controls]=rows().at(-1).insert
  assert.equal(controls.id,'dshx-role-controls')
  assert.equal(controls.config.daily,true)
  assert.notEqual(preset.config.plugins.at(-1).name,old)
  const url=pathToFileURL(controls.name)
  assert.equal((await import(url)).name,'dshx-role-controls')
  for(const name of ['daily-advisors','daily-public','codex-cli','agy','roles','model-catalog','model-discovery']) {
    await import(new URL('../../src/'+name+'.mjs',url))
  }
  assert.match(readFileSync(new URL('client.js',url),'utf8'),/conversation.input.left/)
  run('remove')
  assert.equal(raw(),initial)
})

for(const [version,description] of [['0.1.17',fixedDescription],['0.1.18',previewDescription],
  ['0.1.20',dailyPreset('plugin/orchestrator.mjs').insert[0].config.description]])
test(version+' upgrades with prior control registration and saved presets',t=>{
  const {raw,save,home,rows,run}=fixture(t)
  const base=join(home,'.dsh/dshx-daily')
  const old=dailyPreset(join(base,'a'.repeat(64),'plugin/orchestrator.mjs'))
  old.insert[0].config.description=description
  const before=initial+yaml.stringify([old])
  save(before)
  mkdirSync(base,{mode:0o700})
  const file=join(base,'role-presets.json')
  writeFileSync(file,'existing presets',{mode:0o600})
  const scheduler=join(base,'scheduler.json')
  writeFileSync(scheduler,'existing preferences',{mode:0o600})
  assert.equal(run('status').status,'older')
  const {backup}=run('install')
  assert.equal(readFileSync(backup,'utf8'),before)
  assert.equal(readFileSync(file,'utf8'),'existing presets')
  assert.equal(readFileSync(scheduler,'utf8'),'existing preferences')
  assert.match(rows().at(-1).insert[0].config.description,/自动交给顾问/)
  assert.equal(run('status').status,'installed')
  run('remove')
  assert.deepEqual(yaml.parse(raw()),yaml.parse(initial))
})

test('customized or conflicting controls are preserved instead of being overwritten',t=>{
  const {raw,save,run,rows}=fixture(t)
  run('install')
  const current=rows()
  current.at(-1).insert[1].config.daily=false
  save(yaml.stringify(current))
  const changed=raw()
  for(const action of ['install','remove']) assert.throws(()=>run(action),/自定义/)
  assert.equal(raw(),changed)
  save(initial+'- id: dshx-role-controls\n')
  assert.throws(()=>run('install'),/同名/)
})

test('native YAML reformat and later preference edits survive uninstall including shared insertion blocks',t=>{
  const {raw,save,rows,run}=fixture(t,JSON.stringify(yaml.parse(initial)))
  run('install')
  const now=rows()
  now[1].config.mode='chat'
  now.push({id:'locale',config:{value:'zh-CN'}})
  save(yaml.stringify(now))
  assert.equal(run('status').status,'installed')
  now[2].insert.push(...now.splice(3,1)[0].insert)
  save(yaml.stringify(now))
  const reserialized=raw()
  const res=run('remove')
  assert.equal(readFileSync(res.backup,'utf8'),reserialized)
  now[2].insert.splice(-2)
  assert.deepEqual(rows(),now)
  run('install')
  run('remove')
  assert.deepEqual(rows(),now)
})

test('conflicting, malformed, linked or externally edited profiles are preserved',t=>{
  for (const input of ['not a list','- id: a\n  id: b','- id: preset-dshx\n','- insert: [{ id: preset-dshx }]']) {
    const {raw,run}=fixture(t,input)
    assert.throws(()=>run('install'))
    assert.equal(raw(),input)
  }
  const {run,raw,file,rows,save}=fixture(t)
  renameSync(file,file+'.orig')
  symlinkSync(file+'.orig',file)
  assert.throws(()=>run('install'),/权限/)
  assert.equal(raw(),initial)
  rmSync(file)
  renameSync(file+'.orig',file)
  chmodSync(file,0o644)
  assert.throws(()=>run('install'),/权限/)
  chmodSync(file,0o600)
  run('install')
  const list=rows()
  list.at(-1).insert[0].config.order=99
  save(yaml.stringify(list))
  assert.throws(()=>run('remove'),/自定义/)
  assert.deepEqual(rows(),list)
})

test('changed runtime snapshot is detected, and can be detached without executing it',t=>{
  const {run,rows,raw}=fixture(t)
  run('install')
  const plugin=rows().at(-1).insert[0].config.plugins.at(-1).name
  writeFileSync(plugin,'throw Error("unsafe")')
  assert.throws(()=>run('status'),/快照/)
  assert.throws(()=>run('install'),/快照/)
  run('remove')
  assert.equal(raw(),initial)
})

test('the scoped daily policy is inert in standard mode and filters even late-added child tools',async t=>{
  const {home}=fixture(t)
  const hooks={},tools=new Map(['read','read_image','grep','glob','write','subagent','bash'].map(name=>[name,{name}]))
  const make=(id,preset,origin)=>({
    id,options:{},session:{header:{origin,cwd:home}},
    ctx:{get:()=>({composedPreset:()=>preset}),tools:{restrict:opts=>{hooks.restriction=opts},setRoot:r=>{hooks.root=r}}}
  })
  const lead=make('parent','dshx'),normal=make('n','standard','subagent'),child=make('c','dshx','subagent')
  const agents=new Map([lead,normal,child].map(agent=>[agent.id,agent]))
  apply({
    agents,on:(name,fn)=>{hooks[name]=fn},workingDirectory:{get:()=>home},
    tools:{get:name=>tools.get(name),guard:guard=>{hooks.guard=guard}},
    systemPrompt:{getContextOrder:()=>2,context:spec=>{hooks.prompt=spec.text}}
  },{desktop:true,daily:true})
  hooks['agent/created']({agent:normal})
  assert.equal(hooks.restriction,undefined)
  assert.equal(hooks.prompt({agent:normal}),'')
  assert.equal(hooks.guard({agent:normal,name:'subagent_codex'}),undefined)
  assert.equal(await hooks['agent/pre-step']({agent:normal},async()=>123),123)
  assert.match(hooks.prompt({agent:lead}),/independent read-only work/)
  assert.equal(hooks.guard({agent:lead,name:'subagent_codex'}).info.code,'UNSUPPORTED_DISPATCH')
  for (const id of ['one','two']) hooks['subagent/start']({id,local:true,parentSessionId:lead.id,runId:id})
  const assignment={agent:lead,name:'subagent',arguments:{description:'test',prompt:'test'}}
  assert.equal(hooks.guard(assignment).info.code,'CHILD_LIMIT')
  hooks['subagent/end']({runId:'one'})
  assert.equal(hooks.guard(assignment),undefined)
  hooks['agent/created']({agent:child})
  hooks.root.include({get:name=>tools.get(name),getAll:()=>[...tools.values()]})
  tools.set('cua_run_code',{name:'cua_run_code'})
  assert.deepEqual(hooks.root.getAll().map(d=>d.name),['read','read_image','grep','glob'])
  assert.equal(hooks.root.get('cua_run_code'),undefined)
  assert.equal(hooks.guard({agent:child,name:'cua_run_code'}).info.code,'READ_ONLY_CHILD')
  assert.equal(hooks.root.get('read'),tools.get('read'))
  tools.set('read',{name:'read'})
  assert.equal(hooks.root.get('read'),undefined)
})
