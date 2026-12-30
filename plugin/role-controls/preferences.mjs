// Remember only the four choice keys, including any follow-Sender setting.
// Session ids, ON/OFF overrides, receipts and workspace content stay in memory.
import { existsSync,linkSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { followSender,transportRoles,presetDefaults } from '../../src/roles.mjs'

export const allSources=Object.freeze({'codex-cli':true,agy:true})
export const flag=value=>{
  if(typeof value!=='boolean')throw Error('开关值无效')
  return value
}
export function sourceFlags(value) {
  if(!value||Object.keys(value).length!==2)throw Error('模型来源无效')
  return Object.freeze({'codex-cli':flag(value['codex-cli']),agy:flag(value.agy)})
}
export function preferenceEdit(input) {
  const {revision,key,value}=input??{}
  if(!Number.isSafeInteger(revision)||revision<0||Object.keys(input).length!==3||
    !['enabled','defaultOn','selection','sources'].includes(key))throw Error('设置无效')
  return {revision,key,value:key==='selection'?transportRoles(value):key==='sources'?sourceFlags(value):flag(value)}
}
const initial=Object.freeze({revision:0,enabled:true,defaultOn:false,since:0,selection:followSender,sources:allSources})
function privateJson(file) {
  const stat=lstatSync(file)
  if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||stat.mode&0o077||stat.size>4096||realpathSync(file)!==resolve(file))
    throw Error('调度设置文件不可用')
  return JSON.parse(readFileSync(file,'utf8'))
}
function writePrivate(file,next,check) {
  const dir=dirname(file)
  if(!existsSync(dir))mkdirSync(dir,{mode:0o700,recursive:true})
  if(realpathSync(dir)!==resolve(dir)||lstatSync(dir).uid!==process.getuid()||lstatSync(dir).mode&0o077)
    throw Error('调度设置目录不可用')
  const tmp=join(dir,'.scheduler-'+randomUUID()+'.tmp')
  // Only one window may publish a given revision. Claim the fully written
  // file before re-reading the current revision, then rename atomically.
  const pending=file+'.'+next.revision+'.pending'
  try {
    writeFileSync(tmp,JSON.stringify(next)+'\n',{flag:'wx',mode:0o600,flush:true})
    linkSync(tmp,pending)
    try {
      rmSync(tmp)
      check()
      renameSync(pending,file)
    } catch(error) {
      rmSync(pending,{force:true})
      throw error
    }
  } finally {rmSync(tmp,{force:true})}
}

// Presets contain only model choices, separate from the scheduler defaults.
const names=Object.keys(presetDefaults)
export function presetEdit(input) {
  const {revision,name,selection}=input??{}
  if(!Number.isSafeInteger(revision)||revision<0||!names.includes(name)||Object.keys(input).length!==3)
    throw Error('预设无效')
  return {revision,name,selection:transportRoles(selection)}
}
export function rolePresets(file) {
  let current=Object.freeze({revision:0,values:presetDefaults})
  function get() {
    if(!file||!existsSync(file))return current
    const record=privateJson(file)
    const {revision,values}=record
    if(Object.keys(record).length!==2||!Number.isSafeInteger(revision)||revision<1||!values||Object.keys(values).length!==names.length)
      throw Error('预设文件无效')
    return Object.freeze({revision,values:Object.freeze(Object.fromEntries(
      names.map(name=>[name,transportRoles(values[name])])))
    })
  }
  function edit(input) {
    const {revision,name,selection}=presetEdit(input)
    const previous=get()
    const check=record=>{if(record.revision!==revision)throw Error('预设已变化，请重新打开面板')}
    check(previous)
    const next=Object.freeze({revision:revision+1,values:Object.freeze({...previous.values,[name]:selection})})
    if(file)writePrivate(file,next,()=>check(get()))
    else current=next
    return next
  }
  return {get,edit}
}
export const desktopRolePresets=(home=homedir())=>rolePresets(join(home,'.dsh','dshx-daily','role-presets.json'))

export function preferences(file) {
  function load(){
    if(!file||!existsSync(file))return initial
    const {revision,enabled,defaultOn,since,selection,sources,lastSelection}=privateJson(file)
    if(!Number.isSafeInteger(revision)||revision<1||!Number.isSafeInteger(since)||since<0)throw Error('调度设置版本无效')
    return Object.freeze({revision,enabled:flag(enabled),defaultOn:flag(defaultOn),since,
      selection:transportRoles(selection),sources:sourceFlags(sources),
      ...(lastSelection===undefined?{}:{lastSelection:transportRoles(lastSelection)})})
  }
  let current=load()
  function commit(revision,changes) {
    if(current.revision!==revision)throw Error('设置已变化，请刷新后重试')
    const next={...current,...changes,revision:revision+1}
    if(!next.lastSelection)delete next.lastSelection
    Object.freeze(next)
    if(file)writePrivate(file,next,()=>{
      const latest=load()
      if(latest.revision!==revision){current=latest;throw Error('设置已变化，请刷新后重试')}
    })
    current=next
    return current
  }
  function edit(input) {
    const {revision,key,value}=preferenceEdit(input)
    return commit(revision,{[key]:value,...(key==='selection'?{lastSelection:null}:{}),
      since:key==='defaultOn'&&value&&!current.defaultOn?Date.now():current.since})
  }
  function remember(selection) {
    const lastSelection=selection===null?null:transportRoles(selection)
    if(JSON.stringify(current.lastSelection??null)===JSON.stringify(lastSelection))return current
    return commit(current.revision,{lastSelection})
  }
  return {get:()=>current,edit,remember}
}
export const desktopPreferences=()=>preferences(join(homedir(),'.dsh','dshx-daily','scheduler.json'))

// DSH fixes the preset once a session has started. Activate the same
// orchestration policy in standard sessions without rewriting that preset.
export function scheduler(store,agents) {
  const overrides=new Map(),children=new Map(),turns=new Map(),drafts=new Map()
  const preset=agent=>agent?.ctx?.get('agentPresets')?.composedPreset?.(agent.ctx)
  function eligible(agent) {
    const h=agent?.session?.header
    return !!agent?.id&&!!h&&!h.isSeeded&&h.origin!=='subagent'&&!(h.delegationDepth>0)&&
      ['standard','dshx'].includes(preset(agent))
  }
  const boundary=agent=>agents?.turnBoundaryOf?.(agent.session)
  const busy=agent=>boundary(agent)?.openTurnStartSeq!=null
  function mode(agent) {
    const prefs=store.get()
    if(!prefs.enabled||!eligible(agent))return false
    if(overrides.has(agent.id))return overrides.get(agent.id)
    if(preset(agent)==='dshx')return true
    if(!prefs.defaultOn)return false
    // Desktop reuses the blank composer for "new session". When the default
    // changes in Settings, include that draft, never a previous conversation.
    if(agent.session.header.createdAt>=prefs.since)return true
    // The RPC and turn hooks can expose different objects for the same id.
    if(boundary(agent)?.lastTurn===0)drafts.set(agent.id,prefs.since)
    return drafts.get(agent.id)===prefs.since
  }
  function policy(agent) {
    if(!agent?.id)return false
    const h=agent.session?.header
    if(!h)return false
    if(h.origin==='subagent'||h.delegationDepth>0) {
      // A delegated read must keep its restrictions even when the lead is
      // no longer active or the user later turns the global switch off.
      if(!children.has(agent.id)){
        const parent=agents?.get?.(h.parentSession)
        if(!parent||parent===agent)return false
        children.set(agent.id,children.get(parent.id)??policy(parent))
      }
      return children.get(agent.id)
    }
    if(!eligible(agent))return false
    const seq=boundary(agent)?.openTurnStartSeq
    if(seq==null){turns.delete(agent.id);return mode(agent)}
    const snapshot=turns.get(agent.id)
    if(snapshot?.seq===seq)return snapshot.on
    const on=mode(agent)
    turns.set(agent.id,{seq,on})
    return on
  }
  function toggle(agent,value) {
    if(!store.get().enabled||!eligible(agent)||busy(agent))throw Error('当前会话暂不可切换')
    overrides.set(agent.id,flag(value))
    return mode(agent)
  }
  return {eligible,policy,mode,busy,toggle,preset}
}
