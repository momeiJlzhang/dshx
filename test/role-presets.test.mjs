import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createController } from '../plugin/role-controls/host.mjs'
import { desktopRolePresets,rolePresets } from '../plugin/role-controls/preferences.mjs'
import { createCatalog } from '../src/model-catalog.mjs'
import { followSender,presetDefaults } from '../src/roles.mjs'

const sender={provider:'deepseek-official',model:'deepseek-flash',reasoningEffort:'off'}
const actor=id=>({id,session:{header:{cwd:'/'}},model:{current:()=>sender},
  ctx:{get:key=>key==='agentPresets'?{composedPreset:()=>'dshx'}:undefined}})
const groups=[{source:'codex-cli',id:'advisor',levels:['high','low','ultra']},
  {source:'agy',id:'critic',levels:['low','medium','high']},{source:'agy',id:'planner',levels:[]}]
const catalog=createCatalog(groups,{},sender)
const custom={understand:'sender/max',plan:'codex-cli/advisor/low',execute:'pro/sender',review:'agy/critic/medium'}
const issue=(name,selection,revision=0)=>({name,revision,selection})
function fixture(t){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'dshx-presets-')))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  return {home,file:join(home,'.dsh','dshx-daily','role-presets.json')}
}

test('three built-ins select concrete models and depths even when the Sender uses a different model',async()=>{
  assert.deepEqual(Object.keys(presetDefaults),['快速','均衡','深度'])
  const state=createController(),a=actor('a')
  for(const [name,models,level] of [
    ['快速',['flash','flash','flash','flash'],'low'],
    ['均衡',['flash','pro','flash','pro'],'high'],
    ['深度',['pro','pro','pro','pro'],'max']
  ]){
    const route=state.presets().values[name]
    assert.deepEqual(Object.values(route),models.map(model=>model+'/'+level))
    const view=await state.sessionChange(a,'remember',route)
    const items=Object.values(view.selection).map(key=>view.items[key])
    assert.deepEqual(items.map(i=>[i.model,i.source,i.effort]),models.map(model=>['deepseek-v4-'+model,'dsh',level]))
  }
  assert.deepEqual((await state.sessionChange(a,'inherit')).selection,followSender)
})

test('a saved preset is shared on disk, but defaults, running selections and other slots are snapshots',async t=>{
  const {home,file}=fixture(t),a=actor('a'),b=actor('b')
  const open=()=>createController({load:async()=>catalog,presetStore:desktopRolePresets(home)})
  const day=open(),other=open()
  await Promise.all([day.whenReady(),other.whenReady()])
  assert.deepEqual(day.settings().presets,{revision:0,values:presetDefaults})
  const book=day.savePreset(issue('均衡',custom))
  assert.deepEqual(book,{revision:1,values:{...presetDefaults,均衡:custom}})
  assert.deepEqual(other.read(a).presets,book)
  assert.deepEqual(desktopRolePresets(home).get(),book)
  assert.deepEqual(JSON.parse(readFileSync(file)),book)
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.deepEqual(day.settings().selection,followSender)
  assert.deepEqual(day.read(a).selection,followSender)
  assert.deepEqual(other.read(a).selection,followSender)
  assert.deepEqual(day.read(b).selection,followSender)
  await other.sessionChange(a,'remember',other.presets().values.均衡)
  await day.sessionChange(a,'remember',custom)
  assert.throws(()=>other.savePreset(issue('均衡',followSender,0)),/预设已变化/)
  const changed=other.savePreset(issue('均衡',followSender,1))
  assert.deepEqual(day.settings().presets,changed)
  assert.deepEqual(day.read(a).selection,custom)
  assert.deepEqual(other.read(a).selection,custom)
  assert.deepEqual(day.read(b).selection,followSender)
  assert.deepEqual(day.read(actor('new')).selection,custom)
  assert.equal(day.settings().revision,1)
})

test('an unavailable preset cannot replace current choices or erase its saved profile',async t=>{
  const {home,file}=fixture(t)
  const presets=desktopRolePresets(home)
  const saved=presets.edit(issue('快速',custom))
  const view=createCatalog([],{},sender)
  const day=createController({load:async()=>view,presetStore:presets})
  await day.whenReady()
  const a=actor('a')
  await assert.rejects(day.sessionChange(a,'remember',saved.values.快速),/不可用/)
  assert.deepEqual(day.read(a).selection,followSender)
  assert.throws(()=>day.savePreset(issue('快速',custom,1)),/不可用/)
  assert.deepEqual(day.presets(),saved)
  const edit=issue('快速',followSender,1)
  for(const invalid of [{...edit,extra:'unexpected'},{...edit,name:'other'},{...edit,revision:-1},
    {...edit,selection:{...custom,secret:'unexpected'}},{...edit,selection:{...custom,plan:'../secret'}}]){
    assert.throws(()=>presets.edit(invalid))
  }
  assert.deepEqual(JSON.parse(readFileSync(file)),saved)
  writeFileSync(file,'{broken')
  assert.match(day.read(actor('a')).presets.error,/预设文件不可用/)
  assert.deepEqual(day.settings().selection,followSender)
  assert.throws(()=>day.savePreset(edit))
  assert.equal(readFileSync(file,'utf8'),'{broken')
})

test('two windows cannot publish the same preset revision',t=>{
  const {file}=fixture(t)
  const store=rolePresets(file)
  store.edit(issue('均衡',custom))
  const pending=file+'.2.pending'
  writeFileSync(pending,'another writer',{mode:0o600})
  assert.throws(()=>store.edit(issue('深度',custom,1)),{code:'EEXIST'})
  assert.equal(readFileSync(pending,'utf8'),'another writer')
  assert.equal(store.get().revision,1)
  rmSync(pending)
  assert.equal(store.edit(issue('快速',custom,1)).revision,2)
})

// Render the shipped native client with stateful hooks, using the real host
// for both preset and session saves.
async function openPanel(day,agent){
  let extension,seat
  const react={createElement:(type,props,...children)=>({type,props,children}),
    useId:()=>'test-id',useRef:()=>({}),useLayoutEffect(){},useEffect(){}}
  runInNewContext(readFileSync(new URL('../plugin/role-controls/client.js',import.meta.url),'utf8'),
    {window:{__ModuleLoader__:{load:x=>{extension=x.factory(()=>react)}}}})
  const change=async(id,method,value)=>{
    assert.equal(id,agent.id)
    return {ok:true,value:await day.sessionChange(agent,method,value)}
  }
  const ctx={inject:(_,fn)=>fn(ctx),remote:{$mount:async()=>{},dshxRoles:{
    savePreset:async edit=>({ok:true,value:day.savePreset(edit)}),
    inherit:id=>change(id,'inherit'),remember:(id,value)=>change(id,'remember',value)}},
    slots:{inject:(_,fn)=>fn(),register:(slot,component)=>{if(slot.name==='conversation.input.left')seat={slot,component}}}}
  await extension.apply(ctx)
  const control=seat.component(seat.slot.inject(agent.id))
  const states=[day.read(agent),true,false,'']
  react.useState=()=>[states.shift(),()=>{}]
  const panel=control.type(control.props).children[1]
  let cursor=0
  react.useState=value=>{
    const i=cursor++
    if(!(i in states))states[i]=value
    return [states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v}]
  }
  const draw=()=>{cursor=0;return panel.type({...panel.props,data:day.read(agent)})}
  const find=(node,fn)=>node?.children?fn(node)?node:node.children.map(n=>find(n,fn)).find(Boolean):undefined
  const button=name=>find(draw(),n=>n.type==='button'&&(n.props['aria-label']===name||n.children[0]===name))
  const select=name=>find(draw(),n=>n.type==='select'&&n.props['aria-label']===name)
  const field=name=>select(name)?.props
  const values=n=>n?.type==='option'?[n.props.value]:(n?.children??[]).flatMap(values)
  const options=name=>Array.from(values(select(name)))
  const actions=()=>Array.from(find(draw(),n=>n.props?.className==='dx-actions').children)
    .filter(n=>n?.type==='button').map(n=>n.children[0])
  const click=async name=>{
    const b=button(name)
    assert.ok(b&&!b.props.disabled,name)
    await b.props.onClick()
  }
  return {click,button,field,options,actions,alert:()=>find(draw(),n=>n.props?.role==='alert')?.children[0]}
}

test('edit, save, recall, restore, save as, and apply use distinct actions in the Sender panel',async()=>{
  const day=createController()
  const a=actor('a')
  const {click,field,button}=await openPanel(day,a)
  assert.equal(field('理解思考深度').value,'sender')
  await click('快速')
  assert.equal(field('理解思考深度').value,'flash/low')
  field('理解思考深度').onChange({target:{value:'flash/high'}})
  assert.deepEqual(day.presets().values,presetDefaults)
  await click('保存「快速」')
  assert.deepEqual(day.presets().values.快速,{...presetDefaults.快速,understand:'flash/high'})
  assert.deepEqual(day.current(a.id),followSender)
  await click('均衡')
  assert.equal(field('决策模型').value,'pro')
  await click('快速')
  assert.equal(field('理解思考深度').value,'flash/high')
  await click('恢复初始')
  assert.equal(field('理解思考深度').value,'flash/low')
  assert.equal(day.presets().values.快速.understand,'flash/high')
  await click('保存「快速」')
  assert.deepEqual(day.presets().values,presetDefaults)
  await click('全部跟随发送框')
  await click('保存为预设')
  await click('取消保存')
  assert.equal(day.presets().revision,2)
  await click('保存为预设')
  await click('将当前分工保存至深度预设')
  assert.deepEqual(day.presets().values,{...presetDefaults,深度:followSender})
  await click('均衡')
  assert.equal(button('均衡').props['aria-pressed'],true)
  await click('保存并记住')
  assert.deepEqual(day.current(a.id),presetDefaults.均衡)
  assert.deepEqual(day.settings().selection,followSender)
})

test('a refreshed preset is visible before editing, but a concurrent save cannot silently replace a draft',async()=>{
  const day=createController(),a=actor('a')
  const ui=await openPanel(day,a)
  day.savePreset(issue('深度',followSender))
  await ui.click('深度')
  assert.equal(ui.field('执行思考深度').value,'sender')
  ui.field('执行思考深度').onChange({target:{value:'sender/off'}})
  day.savePreset(issue('深度',presetDefaults.快速,1))
  await ui.click('保存「深度」')
  assert.match(ui.alert(),/预设未保存/)
  assert.equal(ui.field('执行思考深度').value,'sender/off')
  assert.deepEqual(day.presets().values.深度,presetDefaults.快速)
})

test('all Sender pickers offer the full catalog and save exact provider depths',async()=>{
  const day=createController({load:async()=>catalog}),a=actor('a')
  await day.whenReady()
  const {click,field,options,actions}=await openPanel(day,a)
  assert.deepEqual(actions(),['全部跟随发送框','取消','保存并记住'])
  assert.match(field('理解模型').title,/只读检索/)
  assert.match(field('执行模型').title,/按会话权限/)
  for(const role of ['决策','验收'])assert.ok(field(role+'模型').title.includes(day.read(a).publicNotice))
  const choose=(label,value)=>{
    assert.ok(options(label).includes(value),label+' · '+value)
    field(label).onChange({target:{value}})
  }
  const local=['sender','flash','flash41','pro']
  for(const role of ['理解','执行','决策','验收']){
    assert.equal(field(role+'模型').value,'sender')
    assert.equal(field(role+'思考深度').value,'sender')
    const expected=[...local,'codex-cli/advisor','agy/critic','agy/planner']
    assert.deepEqual(new Set(options(role+'模型')),new Set(expected))
  }
  choose('理解思考深度','sender/low')
  choose('理解模型','pro')
  assert.equal(field('理解思考深度').value,'pro/low')
  choose('理解模型','sender')
  assert.equal(field('理解思考深度').value,'sender/low')
  choose('执行模型','flash41')
  assert.equal(field('执行思考深度').value,'flash41/sender')
  assert.deepEqual(options('执行思考深度'),['flash41/sender','flash41/off','flash41/low','flash41/high','flash41/max'])
  choose('执行思考深度','flash41/high')
  choose('决策模型','agy/planner')
  assert.equal(field('决策思考深度'),undefined)
  choose('决策模型','agy/critic')
  assert.deepEqual(options('决策思考深度'),['agy/critic/low','agy/critic/medium','agy/critic/high'])
  choose('决策思考深度','agy/critic/medium')
  choose('验收模型','codex-cli/advisor')
  choose('验收思考深度','codex-cli/advisor/ultra')
  assert.deepEqual(day.current(a.id),followSender)
  await click('保存并记住')
  assert.deepEqual(day.current(a.id),{understand:'sender/low',execute:'flash41/high',plan:'agy/critic/medium',review:'codex-cli/advisor/ultra'})
  const reopened=await openPanel(day,a)
  assert.deepEqual(reopened.actions(),['全部跟随发送框','用全局默认','取消','保存并记住'])
  reopened.field('理解模型').onChange({target:{value:'codex-cli/advisor'}})
  reopened.field('执行模型').onChange({target:{value:'agy/critic'}})
  assert.match(reopened.field('理解模型').title,/通用问题.*发送框.*只读检索/)
  assert.match(reopened.field('执行模型').title,/通用问题.*发送框.*实际修改/)
  reopened.field('理解思考深度').onChange({target:{value:'codex-cli/advisor/ultra'}})
  reopened.field('执行思考深度').onChange({target:{value:'agy/critic/medium'}})
  await reopened.click('保存并记住')
  const applied=await openPanel(day,a)
  assert.equal(applied.field('理解思考深度').value,'codex-cli/advisor/ultra')
  assert.equal(applied.field('执行思考深度').value,'agy/critic/medium')
  await applied.click('全部跟随发送框')
  await applied.click('保存并记住')
  assert.deepEqual(day.current(a.id),followSender)
  await (await openPanel(day,a)).click('用全局默认')
  assert.equal(day.read(a).overridden,false)
})
