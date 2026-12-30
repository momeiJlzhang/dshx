// ACP exposes each model's own thinking options, including models without
// an adjustable level. Both probing and runs get a disposable, empty profile.
import { spawn } from 'node:child_process'
import { existsSync,mkdtempSync,mkdirSync,realpathSync,rmSync } from 'node:fs'
import { basename,join } from 'node:path'
import { userInfo } from 'node:os'
import { createInterface } from 'node:readline'
import { publicSandbox } from './codex-cli.mjs'
import { consumeAdvisory,AdvisoryBoundaryError } from './daily-public.mjs'
import { createCatalog } from './model-catalog.mjs'

const ensure=ok=>{if(!ok)throw new AdvisoryBoundaryError('agy 未确认模型和思考深度，请刷新模型清单。')}
const option=(data,id)=>data?.configOptions?.find(x=>x.id===id)
function levels(data,id) {
  ensure(option(data,'model')?.currentValue===id)
  const thought=option(data,'thought_level')
  if(!thought)return []
  ensure(thought.options?.length>0)
  return thought.options.map(x=>x.value)
}
export function agyPolicy(local,home) {
  // agy uses the native macOS security helper for its own existing login.
  // No shell, inherited workspace, user profile, MCP servers or skill data.
  return publicSandbox(local,local.bin)+'\n(allow process-exec (literal "/usr/bin/security"))\n'+
    '(allow file-read-data (literal '+JSON.stringify(join(home,'Library/Keychains/login.keychain-db'))+'))'
}
async function session(signal,work) {
  signal.throwIfAborted()
  const home=userInfo().homedir
  const path=[join(home,'.local/bin/agy'),'/opt/homebrew/bin/agy','/usr/local/bin/agy'].find(p=>existsSync(p))
  if(!path || process.platform!=='darwin')throw Error('未找到 agy')
  const bin=realpathSync(path)
  ensure(bin===join(home,'.local/bin/agy')||/^\/(?:opt\/homebrew|usr\/local)\/[a-zA-Z0-9_.\/-]+\/agy$/.test(bin))
  // --gemini-dir is relative to the OS home. Never use the daily .gemini.
  const base=mkdtempSync(join(home,'.dshx-agy-')),cwd=join(base,'public'),profile=join(base,'profile')
  let child,closed,lines,waiting,serial=0,total=0,failed=false,text=''
  const reject=()=>{
    failed=true
    waiting?.reject(Error('agy 会话未完成或请求了工具，已停止。'))
    waiting=undefined
    if(child?.exitCode===null)child.kill('SIGTERM')
  }
  try {
    mkdirSync(cwd,{mode:0o700});mkdirSync(profile,{mode:0o700})
    const env={HOME:home,TMPDIR:base,LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
    child=spawn('/usr/bin/sandbox-exec',['-p',agyPolicy({base,profile,bin},home),bin,'acp',
      '--gemini-dir',basename(base),'--app-data-dir','profile','--disable-telemetry',
      '--include-default-customizations=false','--log-file',join(base,'log')],{cwd,env,stdio:['pipe','pipe','ignore']})
    closed=new Promise(resolve=>child.once('close',()=>{resolve();if(waiting)reject()}))
    child.on('error',reject);child.stdin.on('error',reject)
    signal.addEventListener('abort',reject,{once:true})
    child.stdout.on('data',b=>{total+=b.length;if(total>4*1024*1024)reject()})
    lines=createInterface({input:child.stdout})
    let sessionId
    lines.on('line',line=>{
      if(failed)return
      try {
        const packet=JSON.parse(line)
        if(packet.method) {
          // Do not service any client request, including permission, file or terminal RPCs.
          if(packet.id!==undefined)return reject()
          if(packet.method!=='session/update')return
          const {update,sessionId:id}=packet.params
          if(id!==sessionId)return
          if(['tool_call','tool_call_update'].includes(update.sessionUpdate))return reject()
          if(update.sessionUpdate==='agent_message_chunk' && waiting?.method==='session/prompt'){
            ensure(update.content.type==='text' && typeof update.content.text==='string')
            text+=update.content.text
            if(text.length>64000)reject()
          }
          return
        }
        if(!waiting||packet.id!==waiting.id||packet.error||!packet.result)return reject()
        waiting.resolve(packet.result);waiting=undefined
      }catch{reject()}
    })
    const call=(method,params)=>new Promise((resolve,reject)=>{
      signal.throwIfAborted()
      ensure(!failed&&!waiting&&child.exitCode===null)
      const id=++serial
      waiting={id,method,resolve,reject}
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    })
    await call('initialize',{protocolVersion:1,clientInfo:{name:'dshx',version:'1'},clientCapabilities:{}})
    const info=await call('session/new',{cwd,mcpServers:[]})
    sessionId=info.sessionId
    ensure(typeof sessionId==='string'&&sessionId.length>0)
    return await work({info,change:(configId,value)=>call('session/set_config_option',{sessionId,configId,value}),
      prompt:async question=>{
        const result=await call('session/prompt',{sessionId,prompt:[{type:'text',text:question}]})
        ensure(result.stopReason==='end_turn'&&text.trim()&&!failed)
        return text
      }})
  } finally {
    signal.removeEventListener('abort',reject)
    if(child) {
      child.stdin.end()
      const timer=setTimeout(()=>child.kill('SIGKILL'),1200)
      await closed
      clearTimeout(timer)
      lines?.close()
    }
    rmSync(base,{recursive:true,force:true,maxRetries:3})
  }
}
export async function agyGroups({info,change}) {
  const result=[],models=option(info,'model')?.options
  ensure(models?.length>0 && models.length<=128)
  const available=new Set(info.models?.availableModels?.map(x=>x.modelId))
  for(const {value:id,name} of models) {
    const data=await change('model',id)
    const group={id,name,source:'agy',levels:levels(data,id),preferred:option(data,'thought_level')?.currentValue}
    for(const item of Object.values(createCatalog([group]).items)) {
      if(item.source==='agy')ensure(available.delete(item.model))
    }
    result.push(group)
  }
  ensure(!available.size)
  return result
}
export const listAgy=signal=>session(signal,agyGroups)
export async function configureAgy({info,change},item) {
  ensure(item.source==='agy'&&info.models?.availableModels?.some(x=>x.modelId===item.model))
  let data=await change('model',item.id)
  const choices=levels(data,item.id)
  if(item.effort) {
    ensure(choices.includes(item.effort))
    data=await change('thought_level',item.effort)
    ensure(option(data,'model')?.currentValue===item.id&&option(data,'thought_level')?.currentValue===item.effort)
  } else ensure(!choices.length)
  return {requestSource:'agy',requestModel:item.model,requestEffort:item.effort}
}
export async function askAgy(item,request,signal,role) {
  const {prompt,validate}=consumeAdvisory(request,role,'agy',item.model,item.effort)
  return session(signal,async api=>{
    const confirmed=await configureAgy(api,item)
    validate()
    return {...confirmed,text:await api.prompt(prompt)}
  })
}
