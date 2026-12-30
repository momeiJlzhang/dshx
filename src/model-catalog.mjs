// A choice identifies a client, a model and one of its advertised levels.
// Keep the old aliases for the default route and existing local commands.
export const sourceNames=Object.freeze({dsh:'DSH 内置','codex-cli':'Codex CLI',agy:'agy'})
export const builtins=[
  ['flash','deepseek-v4-flash','DeepSeek V4 Flash'],
  ['pro','deepseek-v4-pro','DeepSeek V4 Pro'],
  ['flash41','deepseek-flash','DeepSeek V4.1 Flash']
]
export const builtinEfforts=Object.freeze(['off','low','high','max'])
const builtinNames=new Set(['sender',...builtins.map(([key])=>key)])
const officialProviders=new Set(['deepseek-official','deepseek-account'])
const customProviderName=/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/
const customModelId=/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,199}$/
// Keep model tracking independent of depth tracking. "sender/low" follows
// the model only, "pro/sender" follows depth only, "sender" follows both.
export function builtinKey(value) {
  if(typeof value!=='string'||value.length>24)return false
  const [model,effort,...rest]=value.split('/')
  return !rest.length && builtinNames.has(model) && (builtinEfforts.includes(effort) ||
    (model!=='sender' && effort==='sender'))
}
// A sender handoff contains only an existing DSH route and its effort. Besides
// the official built-ins, accept a configured custom route (for example an
// arkcli-agent-plan model) as a local DSH role. Never transfer an endpoint,
// project, credential, session, or inference text.
export function senderRoute(selection) {
  const {provider,model,reasoningEffort}=selection??{}
  if(typeof provider!=='string' || typeof model!=='string' || !builtinEfforts.includes(reasoningEffort))return
  if(officialProviders.has(provider)) {
    if(!builtins.some(([,id])=>id===model))return
  } else if(!customProviderName.test(provider) || !customModelId.test(model))return
  return Object.freeze({provider,model,reasoningEffort})
}
export function checkedSender(input) {
  const route=senderRoute(input)
  if(!route||Object.keys(input).length!==3)throw Error('发送框的模型或思考深度不可用')
  return route
}
const aliases={'gpt-6.3-astra':'astra','gpt-6.2-astra':'6.2'}
const label={'gpt-6.3-astra':'6.3 Astra','gpt-6.2-astra':'6.2 Astra'}
const validId=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(s)
const validLevel=s=>typeof s==='string' && /^[a-z][a-z0-9_-]{0,23}$/.test(s)
const ensure=ok=>{if(!ok) throw Error('模型清单或思考深度无效')}
const display=(text,id)=>typeof text==='string' && /^[\p{L}\p{N} ().+_-]{1,88}$/u.test(text)?text:id
export function choiceKey(source,id,effort) {
  ensure(['codex-cli','agy'].includes(source) && validId(id) && (effort===null || validLevel(effort)))
  if (source==='codex-cli' && effort==='high' && Object.hasOwn(aliases,id)) return aliases[id]
  return source+'/'+id+'/'+(effort??'-')
}
// Only four bounded keys cross the preferences boundary. A catalog lookup in
// the host still has to authorize each exact choice before save and dispatch.
export function externalKey(value) {
  if(typeof value!=='string' || value.length>145) return false
  const [source,id,level,...rest]=value.split('/')
  if(rest.length || !['codex-cli','agy'].includes(source) || !validId(id) || !(level==='-'||validLevel(level)))return false
  return choiceKey(source,id,level==='-'?null:level)===value
}
export function codexGroups(payload) {
  ensure(Array.isArray(payload?.models))
  return payload.models.filter(m=>m?.visibility==='list').map(m=>{
    const levels=m.supported_reasoning_levels?.map(x=>x.effort)??[]
    return {id:m.slug,name:Object.hasOwn(label,m.slug)?label[m.slug]:m.display_name,
      source:'codex-cli',levels,preferred:m.default_reasoning_level}
  })
}
export function createCatalog(groups=[],statuses={},sender,limits,template=false) {
  ensure(Array.isArray(groups) && groups.length<512)
  const items={},families={},external=[],internal=[]
  const put=(key,id,name,source,family,effort,extra)=>{
    ensure(!Object.hasOwn(items,key))
    const model=source==='agy'&&effort?id+'-'+effort:id
    items[key]=Object.freeze({key,id,model,name,source,family,effort,...extra})
  }
  const addBuiltin=(key,id,name,provider)=>{
    // Keep old keys readable without a sender. Native catalogs
    // always specify capabilities, even when the sender is unavailable.
    const options=[]
    const depths=limits?.[key]??builtinEfforts
    ensure(Array.isArray(depths)&&depths.every(level=>builtinEfforts.includes(level)))
    const add=(alias,effort,followEffort=false)=>{
      put(alias,id,name,'dsh',key,effort,{provider,followEffort})
      options.push(alias)
    }
    if(template) {
      add(key==='sender'?'sender':key+'/sender','sender',true)
    } else if(sender && depths.includes(sender.reasoningEffort)) {
      add(key==='sender'?'sender':key+'/sender',sender.reasoningEffort,true)
    } else if(!sender && !limits) {
      add(key,null)
    }
    for(const level of depths) add(key+'/'+level,level)
    if(!options.length)return
    const initial=options.find(k=>items[k].followEffort || items[k].effort===null)??
      options.find(k=>items[k].effort==='high')??options[0]
    families[key]={key,name,source:'dsh',options,initial}
    internal.push(...options)
  }
  let customSender=false
  if(template)addBuiltin('sender','sender','当前发送框',null)
  else if(sender) {
    sender=checkedSender(sender)
    const {model,provider}=sender
    customSender=!officialProviders.has(provider)
    addBuiltin('sender',model,builtins.find(([,id])=>id===model)?.[2]??model,provider)
  }
  // Official models are not assumed to exist beside a custom-only deployment.
  // They remain visible when the sender itself is on an official route, and in
  // the static template used before a concrete session route is known.
  if(!customSender) for(const [key,id,name] of builtins) addBuiltin(key,id,name,'deepseek-official')
  for(const {id,name,source,levels,preferred} of groups) {
    ensure(Array.isArray(levels)&&levels.length<32&&levels.every(validLevel))
    const family=source+'/'+id,title=display(name,id)
    ensure(!Object.hasOwn(families,family))
    const options=(levels.length?levels:[null]).map(effort=>{
      const key=choiceKey(source,id,effort)
      put(key,id,title,source,family,effort)
      external.push(key)
      return key
    })
    const initial=options.find(k=>['astra','6.2'].includes(k))??options.find(k=>items[k].effort===preferred)??options[0]
    families[family]={key:family,name:title,source,options,initial}
  }
  const project=map=>Object.freeze(Object.fromEntries(Object.entries(items).map(([key,entry])=>[key,map(entry)])))
  const names=project(i=>i.name),models=project(i=>i.model),sources=project(i=>i.source)
  const modelLabels=project(i=>i.name+' · '+sourceNames[i.source])
  const available=Object.freeze([...external,...internal])
  // All pickers list the same capabilities. Workspace access is determined
  // separately, never by passing an external selection to the DSH session.
  const options={understand:available,execute:available,plan:available,review:available}
  return {items,families,models,names,sources,modelLabels,options,statuses,groups,sender,limits}
}
// Keep the original IDs for saved high-effort routes.
// Desktop only enables external options from its freshly loaded CLI catalogs.
export const classic=createCatalog(Object.keys(aliases).map(id=>({id,name:label[id],source:'codex-cli',levels:['high']})))
