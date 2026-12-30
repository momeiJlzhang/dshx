import { preferences,desktopPreferences,rolePresets,desktopRolePresets,presetEdit,scheduler as createScheduler,preferenceEdit,flag,allSources } from './preferences.mjs'
import { apply as attachPolicy,inject as policyServices } from '../orchestrator.mjs'
import { attachDaily } from './daily.mjs'
import { discoverCatalog } from '../../src/model-discovery.mjs'
import { classic,createCatalog,senderRoute,builtins,builtinEfforts } from '../../src/model-catalog.mjs'
import { followSender,presetDefaults,roles,transportRoles,checkedRoles,workspaceRoles,workspaceRoutes,publicRoles,publicNotice,sourceNames } from '../../src/roles.mjs'

export const name='dshx-role-controls'
export const inject=['typert','agents']
const serviceKey='dshxRoles'
const strict=(typeSymbol,parse)=>({mode:'strict',typeSymbol,create:()=>({parse})})
const idCodec=strict('@deepseek-ai/dsh-session/types#SessionId',id=>{
  if (typeof id!=='string' || !id || id.length>256) throw Error('无效会话')
  return id
})
const modelCodec=strict('dshx-selection',transportRoles)
const payloads={remember:['selection',modelCodec],
  savePreset:['preset',strict('dshx-preset',presetEdit)],toggle:['on',strict('dshx-flag',flag)],configure:['change',strict('dshx-change',preferenceEdit)]}
const globalMethods=['settings','configure','refreshSources','savePreset']
export const contribution={package:name,descriptors:['read','reload','toggle','remember','inherit',...globalMethods].map(method=>{
  const global=globalMethods.includes(method),arg=payloads[method]
  return {id:name+'#dshxRoles/'+method,namespace:serviceKey,method,service:serviceKey,invocation:{kind:'direct'},
    ...(!global?{scope:{context:'agent',wire:'agentId'}}:{}),result:{mode:'src-json'},
    parameters:[...(!global?[{name:'agent',wire:'agentId',source:'lookup',lookup:'agent',codec:idCodec}]:[]),
      ...(arg?[{name:arg[0],wire:arg[0],source:'json',codec:arg[1]}]:[])]}
})}

// The native composer uses the session's pending/last choice ahead of
// the profile default. Reading it does not mutate either selection.
function senderSelection(agent) {
  const choice=agent.model
  const recorded=choice?.recordedSelection?choice.recordedSelection():choice?.current?.()
  return recorded??agent.ctx.get('agentDefaultModel')?.currentSelection?.()??choice?.current?.()
}

export function createController({load,store=preferences(),agents,presetStore=rolePresets()}={}) {
  const scheduler=createScheduler(store,agents)
  const sources=()=>store.get().sources
  const sessions=new Map(),receipts=new Map(),senders=new Map()
  // The synchronous inbox hook cannot await a directory lookup. Cache the
  // defaults shown in the composer and revalidate at step admission.
  const nativeDefaults=new Map()
  const defaultEffort=({provider,model})=>nativeDefaults.get(provider+'/'+model)
  let catalog=load?createCatalog():classic,loading=null,generation=0
  function refresh(reset=false) {
    if(!load||(!reset && loading))return loading
    const token=++generation,allowed=sources()
    if(reset)catalog=createCatalog()
    if(!store.get().enabled){loading=null;return}
    loading=Promise.resolve().then(()=>load(undefined,18000,allowed)).then(next=>{
      if(token===generation)catalog=next
    },()=>{
      if(token===generation)catalog=createCatalog([],Object.fromEntries(['codex-cli','agy'].map(s=>[s,{count:0,error:'读取失败'}])))
    }).finally(()=>{if(token===generation)loading=null})
    return loading
  }
  refresh()
  function current(id) {return sessions.get(id)??store.get().selection}
  // The DSHX preset can start ON with no Sender toggle or even no mounted UI.
  // Snapshot its choice once so a save in another window cannot reroute it.
  const activated=new Set()
  function recall(id) {
    activated.add(id)
    const last=store.get().lastSelection
    if(last&&!sessions.has(id))sessions.set(id,last)
    const route=current(id)
    // Retry a failed startup catalog lookup, never a model request.
    if(Object.keys(roles).some(role=>{
      const key=route[role]
      const source=classic.items[key]?.source??key.split('/')[0]
      return sources()[source]&&catalog.statuses[source]?.error
    }))refresh()
  }
  function selectionFor(agent) {
    if(!activated.has(agent.id)&&scheduler.preset(agent)==='dshx'&&scheduler.mode(agent))
      recall(agent.id)
    return current(agent.id)
  }
  function canAdvise(items) {
    const prefs=store.get()
    return prefs.enabled&&Object.values(items).every(item=>item.source==='dsh'||
      prefs.sources[item.source]&&catalog.items[item.key]?.model===item.model&&catalog.items[item.key]?.effort===item.effort)
  }
  const senderOf=agent=>senders.get(agent.id)??senderSelection(agent)
  function catalogFor(agent,selection=senderOf(agent)) {
    const sender=senderRoute(selection)
    return sender?createCatalog(catalog.groups,catalog.statuses,sender):catalog
  }
  async function resolve(agent,choice=senderOf(agent),signal) {
    if(!enabled(agent))return catalog
    const llm=agent.ctx.get('llm')
    if(!llm?.resolveModelInfo)return catalogFor(agent,choice)
    // The picker only needs native capability metadata.
    const limits={}
    const routes=builtins.map(([key,model])=>[key,'deepseek-official',model])
    const selectable=senderRoute({...choice,reasoningEffort:'high'})
    if(selectable && selectable.provider!=='deepseek-official') {
      routes.push(['sender',selectable.provider,selectable.model])
    }
    let sender
    await Promise.all(routes.map(async([key,provider,model])=>{
      let info
      try { info=await llm.resolveModelInfo(provider,model,...(signal?[signal]:[])) } catch {}
      const levels=info?.reasoning?.efforts
      const allowed=Array.isArray(levels)?builtinEfforts.filter(e=>levels.some(l=>l?.id===e)):
        builtinEfforts.filter(e=>info?.reasoning?.defaultEffort===e)
      limits[key]=allowed
      if(!signal?.aborted){
        const initial=info?.reasoning?.defaultEffort
        if(allowed.includes(initial))nativeDefaults.set(provider+'/'+model,initial)
        else nativeDefaults.delete(provider+'/'+model)
      }
      if(selectable?.provider===provider && selectable.model===model) {
        const effort=choice.reasoningEffort===undefined?info?.reasoning?.defaultEffort:choice.reasoningEffort
        if(allowed.includes(effort)) {
          sender=senderRoute({model,provider,reasoningEffort:effort})
          limits.sender=allowed
        }
      }
    }))
    return createCatalog(catalog.groups,catalog.statuses,sender,limits)
  }
  function enabled(agent) {
    return store.get().enabled && scheduler.eligible(agent)
  }
  function presets() {
    try {return presetStore.get()}
    catch {return {revision:-1,values:{},error:'预设文件不可用，原有预设未改动。'}}
  }
  function shared({models,names,modelLabels,sources,items,families,options,statuses}) {
    return {models,names,modelLabels,sources,sourceNames,followSender,roles,publicRoles,
      publicNotice,
      presetDefaults,presets:presets(),
      loading:!!loading,items,families,options,statuses}
  }
  function read(agent,view) {
    if (!enabled(agent)) return null
    view??=catalogFor(agent)
    const selection=selectionFor(agent)
    return {selection,on:scheduler.mode(agent),busy:scheduler.busy(agent),overridden:sessions.has(agent.id),
      nextSelection:sessions.get(agent.id)??store.get().lastSelection??store.get().selection,
      receipt:receipts.get(agent.id)??null,...shared(view)}
  }
  const template=()=>createCatalog(catalog.groups,catalog.statuses,undefined,undefined,true)
  function settings() {
    const {revision,enabled,defaultOn,selection,sources:allowed}=store.get()
    return {global:true,revision,enabled,defaultOn,selection,allowed,...shared(template())}
  }
  function savePreset(input) {
    if(loading||!store.get().enabled)throw Error('模型清单尚未就绪')
    const change=presetEdit(input)
    checkedRoles(change.selection,template())
    return presetStore.edit(change)
  }
  function configure(edit) {
    const change=preferenceEdit(edit)
    if(change.key==='selection'){
      if(loading||!store.get().enabled)throw Error('模型清单尚未就绪')
      const view=template()
      checkedRoles(change.value,view)
    }
    store.edit(change)
    if(['enabled','sources'].includes(change.key))refresh(true)
    return settings()
  }
  async function refreshSources(){
    await refresh()
    return settings()
  }
  async function sessionChange(agent,method,value) {
    if(!enabled(agent))throw Error('当前会话不可用')
    if(method==='toggle'){
      scheduler.toggle(agent,value)
      if(value)recall(agent.id)
    }
    else {
      if(!scheduler.mode(agent)||scheduler.busy(agent))throw Error('请先开启调度并等待当前任务结束')
      if(method==='inherit'){
        store.remember(null)
        sessions.delete(agent.id)
      }
      else if(method==='remember'){
        const view=await resolve(agent)
        if(loading||!enabled(agent)||!scheduler.mode(agent)||scheduler.busy(agent))throw Error('会话状态已变化')
        const next=checkedRoles(value,view)
        workspaceRoutes(Object.fromEntries(workspaceRoles.map(k=>[k,view.items[next[k]]])),view.items.sender)
        store.remember(next)
        sessions.set(agent.id,next)
      } else throw Error('未知操作')
    }
    return read(agent,await resolve(agent))
  }
  async function reload(agent) {
    if(!enabled(agent))return null
    await refresh()
    return read(agent,await resolve(agent))
  }
  return {sessions,receipts,senders,defaultEffort,current,selectionFor,canAdvise,read,reload,resolve,scheduler,settings,configure,refreshSources,sessionChange,presets,savePreset,
    get catalog(){return catalog},whenReady:()=>loading}
}

export function apply(ctx) {
  const state=createController({load:discoverCatalog,store:desktopPreferences(),agents:ctx.agents,presetStore:desktopRolePresets()})
  if(ctx.inject)ctx.inject(policyServices,scope=>{
    attachPolicy(scope,{desktop:true,daily:true,standardGate:state.scheduler.policy})
    attachDaily(scope,state)
  })
  const service={
    read:async agent=>state.read(agent,await state.resolve(agent)),
    reload:state.reload,savePreset:state.savePreset,settings:state.settings,configure:state.configure,refreshSources:state.refreshSources,
    toggle:(agent,value)=>state.sessionChange(agent,'toggle',value),
    remember:(agent,value)=>state.sessionChange(agent,'remember',value),
    inherit:agent=>state.sessionChange(agent,'inherit')
  }
  service.typertRemote={namespace:serviceKey,serviceKey,service}
  ctx.provide('dshxRoleState',state)
  ctx.provide(serviceKey,service)
  ctx.typert.register({package:name,face:'host',schemas:[],model:{services:[],events:[],objects:[]},invocations:contribution.descriptors})
}
