// The user profile belongs to the native CLI. Only that CLI may read its
// existing login. No user config, project directory or session is mounted.
import { execFile,spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { existsSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { userInfo } from 'node:os'
import { consumeAdvisory,AdvisoryBoundaryError } from './daily-public.mjs'
import { codexGroups,choiceKey } from './model-catalog.mjs'

const execute=promisify(execFile)
const sandbox='/usr/bin/sandbox-exec'
const disabled=['shell_tool','shell_snapshot','memories','plugins','apps','multi_agent','multi_agent_v2','multi_agent_v2_dynamic_tools','unified_exec',
  'skill_search','hooks','image_generation','computer_use','incremental_tools',
  'incremental_tools_legacy','incremental_tools_legacy_gcp']
const stale='外部模型上下文预检未通过，未发送题目。'
const ensure=ok=>{if (!ok) throw new AdvisoryBoundaryError(stale)}
function client() {
  ensure(process.platform==='darwin' && existsSync(sandbox))
  const path=['/opt/homebrew/bin/codex','/usr/local/bin/codex'].find(p=>existsSync(p))
  ensure(path)
  const bin=realpathSync(path)
  ensure(/^\/(?:opt\/homebrew|usr\/local)\/[a-zA-Z0-9_.\/-]+\/codex$/.test(bin))
  return bin
}

// Extra restrictions are additive to the host's controls. Deny project reads
// even when the native CLI discovers files outside its working directory.
export function publicSandbox({base,profile,bin},login) {
  const literal=JSON.stringify
  return ['(version 1)','(allow default)',
    '(deny process-exec)','(allow process-exec (literal '+literal(bin)+'))',
    '(deny file-read-data file-write* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/tmp") (subpath "/private/var/folders"))',
    '(allow file-read-data file-write* (subpath '+literal(base)+'))',
    '(deny file-read-data file-write* (subpath '+literal(join(profile,'skills'))+'))',
    login?'(allow file-read-data (literal '+literal(login)+'))':'(deny network*)'
  ].join('\n')
}

// CLI 0.173.0 includes different built-in role notices depending on model.
// Pin each known notice and its position. Do not accept arbitrary instructions.
const notices=['0494965ec0a2431ccb392585f866432750cd8b53a7bb3420d881421f841e7048',
  '7069a9f039694cd8325c7e2e3dc61f6da1eead8f92d0d42b606edda70ad42515',
  '7fe566c55d7320ce363808ff02429dded3a459b7358867edc9d1f55b3a234d85']
const lastNotice='6ded806e3cdbb35599ecaf8742574bc5274908472b1729090010c404c2151e8e'
// Codex 0.179.0 emits its deferred namespace list as a second block on the
// permissions message. Pin that block while retaining compatibility with the
// one-block shape used by earlier CLI releases.
const toolNotice='069e72385ecba65626fdc8a91eee712bc20329169b371e47ccf374ebe294b18d'
// Ultra has a separate built-in notice. Tool disabling, max_threads=1 and
// max_depth=0 apply to all levels. Still reject any additional tool payload.
const ultraNotice='f7e90c3b4fe2212b77dd031adb8240c7e932abed003173f1e458cd2f66c395d8'
export function verifyPublicContext(items,prompt,cwd,model,effort) {
  ensure(Array.isArray(items) && (items.length===3 || (model && items.length===5)))
  const texts=items.map((item,i)=>{
    ensure(item?.type==='message' && item.role===(i>=items.length-2?'user':'developer'))
    ensure(item.content?.length===1 || (i===0 && item.content.length===2))
    const block=item.content[0]
    ensure(block?.type==='input_text' && typeof block.text==='string')
    if (i===0 && item.content.length===2) {
      const extra=item.content[1]
      ensure(extra?.type==='input_text' && typeof extra.text==='string' &&
        createHash('sha256').update(extra.text).digest('hex')===toolNotice)
    }
    return block.text
  })
  const permissions=texts[0],environment=texts.at(-2),question=texts.at(-1)
  const roleNotice=notices[['gpt-6.2-astra','gpt-6.3-astra'].includes(model)?0:['gpt-5.6-terra','gpt-5.6-sol'].includes(model)?2:1]
  for (const [i,text] of texts.slice(1,-2).entries()) {
    const digest=createHash('sha256').update(text).digest('hex')
    ensure(digest===(i===0?roleNotice:effort==='ultra'?ultraNotice:lastNotice))
  }
  ensure(question===prompt && permissions.startsWith('<permissions instructions>') &&
    permissions.endsWith('</permissions instructions>') && environment.startsWith('<environment_context>') &&
    environment.endsWith('</environment_context>') && environment.includes('<cwd>'+cwd+'</cwd>') &&
    environment.includes('<root>'+cwd+'</root>'))
  const context=permissions+environment.replaceAll(cwd,'')
  ensure(!/AGENTS\.md|SKILL\.md|skills_instructions|<INSTRUCTIONS>|\.codex\/|\.agents\/|\/Users\/|\/Volumes\/|\/private\/|memory_summary/i.test(context))
}

async function inspect(local,model,prompt,flags,options,effort) {
  try {
    const {stdout}=await execute(sandbox,['-p',publicSandbox(local),local.bin,'debug','prompt-input',
      '-c','model='+JSON.stringify(model),'-c','sandbox_mode="read-only"',...flags,prompt],options)
    verifyPublicContext(JSON.parse(stdout),prompt,local.cwd,model,effort)
  } catch { throw new AdvisoryBoundaryError(stale) }
}

function linkLogin(profile) {
  const login=join(userInfo().homedir,'.codex','auth.json')
  ensure(lstatSync(login,{throwIfNoEntry:false})?.isFile())
  symlinkSync(login,join(profile,'auth.json'))
  return login
}
async function isolated(signal,work) {
  signal.throwIfAborted()
  const bin=client()
  const base=mkdtempSync('/private/tmp/dshx-public-')
  const cwd=join(base,'public'),profile=join(base,'profile')
  try {
    for (const dir of [cwd,profile]) mkdirSync(dir,{mode:0o700})
    const env={HOME:base,CODEX_HOME:profile,TMPDIR:base,LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
    return await work({base,cwd,profile,bin},{env,cwd,signal,maxBuffer:8*1024*1024,encoding:'utf8'})
  } finally { rmSync(base,{recursive:true,force:true,maxRetries:3}) }
}

// Reuse one Codex app-server per DSHX run. Plan and review each get a fresh
// ephemeral thread, so their prompts and histories stay isolated while the
// process, sandbox policy and CLI startup are shared.
class AstraAppServer {
  constructor(model,effort) {
    this.model=model
    this.effort=effort
    this.closed=false
    this.ready=false
    this.starting=null
    this.child=null
    this.seq=0
    this.pending=new Map()
    this.turns=new Map()
    this.base=null
    this.exitHook=null
  }
  detach() {
    if(this.closed)return
    this.child?.unref?.()
    this.child?.stdout?.unref?.()
    this.child?.stderr?.unref?.()
    this.child?.stdin?.unref?.()
    if(!this.exitHook) {
      this.exitHook=()=>this.close()
      process.once('exit',this.exitHook)
    }
  }
  fail(error) {
    if(this.closed)return
    this.closed=true
    this.ready=false
    if(this.exitHook) {process.off('exit',this.exitHook);this.exitHook=null}
    const cause=error instanceof Error?error:Error(String(error||'Codex app-server 已退出'))
    for(const {reject} of this.pending.values())reject(cause)
    this.pending.clear()
    for(const turn of this.turns.values())turn.reject(cause)
    this.turns.clear()
    try {this.child?.stdin.end()} catch {}
    try {this.child?.kill('SIGTERM')} catch {}
    if(this.base)rmSync(this.base,{recursive:true,force:true,maxRetries:3})
  }
  onLine(line) {
    let packet
    try {packet=JSON.parse(line)} catch {this.fail(Error('Codex app-server 返回非法 JSON'));return}
    if(packet.id!==undefined&&this.pending.has(packet.id)) {
      const job=this.pending.get(packet.id)
      this.pending.delete(packet.id)
      if(packet.error)job.reject(Error(packet.error.message||'Codex app-server 请求失败'))
      else job.resolve(packet.result)
      return
    }
    if(packet.method&&packet.id!==undefined) {
      this.fail(Error('Codex app-server 请求了未授权的客户端操作'))
      return
    }
    const params=packet.params??{},threadId=params.threadId
    const turn=threadId?this.turns.get(threadId):undefined
    if(!turn)return
    if(params.turnId&&turn.id&&params.turnId!==turn.id)return
    if(packet.method==='item/agentMessage/delta') {
      if(typeof params.delta==='string')turn.text+=params.delta
      return
    }
    if(packet.method==='item/completed') {
      const item=params.item
      if(item?.type==='agentMessage'&&typeof item.text==='string')turn.text=item.text
      else if(item?.type&&!["reasoning","userMessage"].includes(item.type))
        turn.error=Error('Codex app-server 请求了工具或非文本输出')
      return
    }
    if(packet.method==='thread/tokenUsage/updated') {
      turn.usage=params.tokenUsage?.last??params.tokenUsage?.total
      return
    }
    if(packet.method==='turn/completed') {
      const result=params.turn??{}
      if(result.status!=='completed'||result.error||turn.error) {
        turn.reject(turn.error||Error(result.error?.message||'Codex app-server turn 未完成'))
      } else {
        if(!turn.text&&Array.isArray(result.items)) {
          const item=result.items.find(item=>item?.type==='agentMessage'&&typeof item.text==='string')
          if(item)turn.text=item.text
        }
        turn.resolve({text:turn.text,usage:turn.usage})
      }
      this.turns.delete(threadId)
    }
  }
  request(method,params,signal) {
    if(this.closed||!this.child)throw Error('Codex app-server 不可用')
    signal?.throwIfAborted()
    const id=++this.seq
    const job=new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}))
    try {this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')}
    catch(error) {this.pending.delete(id);throw error}
    if(!signal)return job
    return new Promise((resolve,reject)=>{
      let abort
      const done=(fn,value)=>{if(abort)signal.removeEventListener('abort',abort);fn(value)}
      abort=()=>{this.pending.delete(id);reject(signal.reason)}
      signal.addEventListener('abort',abort,{once:true})
      job.then(value=>done(resolve,value),error=>done(reject,error))
    })
  }
  async start(prompt,signal) {
    const bin=client()
    const base=mkdtempSync('/private/tmp/dshx-public-app-')
    const cwd=join(base,'public'),profile=join(base,'profile')
    mkdirSync(cwd,{mode:0o700});mkdirSync(profile,{mode:0o700});mkdirSync(join(profile,'skills'),{mode:0o700})
    this.base=base
    const login=linkLogin(profile)
    const local={base,cwd,profile,bin}
    const env={HOME:base,CODEX_HOME:profile,TMPDIR:base,LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}
    const options={env,cwd,signal,maxBuffer:8*1024*1024,encoding:'utf8'}
    const flags=codexFlags(this.effort)
    await inspect(local,this.model,prompt,flags,options,this.effort)
    signal.throwIfAborted()
    const args=['-p',publicSandbox(local,login),bin,'app-server','--listen','stdio://',...flags]
    this.child=spawn(sandbox,args,{cwd,env,stdio:['pipe','pipe','pipe']})
    let buffer=''
    this.child.stdout.on('data',chunk=>{
      buffer+=chunk.toString()
      let end
      while((end=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
        if(line.trim())this.onLine(line)
      }
    })
    this.child.stderr.on('data',()=>{})
    this.child.on('error',error=>this.fail(error))
    this.child.on('close',(code,signalName)=>{
      if(!this.closed)this.fail(Error('Codex app-server 已退出 '+(code??signalName??'')))
    })
    await this.request('initialize',{clientInfo:{name:'dshx-role-controls',version:'0.1.29-local.9'},capabilities:{}},signal)
    this.ready=true
  }
  async ensure(prompt,signal) {
    if(this.closed)throw Error('Codex app-server 不可用')
    if(this.ready)return
    if(!this.starting) {
      this.starting=this.start(prompt,signal).catch(error=>{this.fail(error);throw error})
    }
    await this.starting
  }
  async turn(prompt,signal,validate) {
    await this.ensure(prompt,signal)
    signal.throwIfAborted();validate()
    const started=await this.request('thread/start',{cwd:join(this.base,'public'),model:this.model,approvalPolicy:'never',sandbox:'read-only',ephemeral:true},signal)
    const threadId=started?.thread?.id
    if(typeof threadId!=='string')throw Error('Codex app-server 未返回 thread')
    const turnPromise=new Promise((resolve,reject)=>this.turns.set(threadId,{id:null,text:'',usage:null,resolve,reject}))
    const clientUserMessageId='dshx-'+Date.now()+'-'+(++this.seq)
    try {
      const response=await this.request('turn/start',{threadId,clientUserMessageId,input:[{type:'text',text:prompt}],model:this.model,effort:this.effort,sandboxPolicy:{type:'readOnly'}},signal)
      const id=response?.turn?.id
      const turn=this.turns.get(threadId)
      if(!turn||typeof id!=='string')throw Error('Codex app-server 未返回 turn')
      turn.id=id
      const result=await (signal?new Promise((resolve,reject)=>{
        let abort
        const done=(fn,value)=>{if(abort)signal.removeEventListener('abort',abort);fn(value)}
        // Cancel only this turn. The app-server is shared with the other
        // role, so a timeout must interrupt its thread instead of closing
        // the process and rejecting the sibling turn.
        abort=()=>{
          const current=this.turns.get(threadId)
          if(current===turn){
            this.turns.delete(threadId)
            if(typeof current.id==='string'){
              try {this.request('turn/interrupt',{threadId,turnId:current.id}).catch(()=>{})}
              catch {}
            }
          }
          reject(signal.reason)
        }
        signal.addEventListener('abort',abort,{once:true})
        turnPromise.then(value=>done(resolve,value),error=>done(reject,error))
      }):turnPromise)
      if(!result.text?.trim())throw Error('Codex app-server 未返回文本')
      return result
    } finally {this.turns.delete(threadId)}
  }
  close() {
    if(this.closed)return
    this.closed=true
    if(this.exitHook) {process.off('exit',this.exitHook);this.exitHook=null}
    try {this.child?.stdin.end()} catch {}
    try {this.child?.kill('SIGTERM')} catch {}
    for(const {reject} of this.pending.values())reject(Error('Codex app-server 已关闭'))
    this.pending.clear()
    for(const turn of this.turns.values())turn.reject(Error('Codex app-server 已关闭'))
    this.turns.clear()
    if(this.base)rmSync(this.base,{recursive:true,force:true,maxRetries:3})
  }
}

export function createAstraSessionManager() {
  const sessions=new Map()
  return {
    async call(model,effort,prompt,signal,validate) {
      const key=model+'/'+(effort??'-')
      let session=sessions.get(key)
      if(!session||session.closed) {
        session=new AstraAppServer(model,effort)
        sessions.set(key,session)
      }
      try {return await session.turn(prompt,signal,validate)}
      catch(error) {if(session.closed)sessions.delete(key);throw error}
    },
    detach() {for(const session of sessions.values())session.detach?.()},
    close() {for(const session of sessions.values())session.close();sessions.clear()}
  }
}
export const listCodex=signal=>isolated(signal,async(local,options)=>{
  const policy=publicSandbox(local,linkLogin(local.profile))
  // The CLI can quietly return its bundled list if refresh fails. This
  // profile starts empty, so a fresh cache distinguishes a real refresh.
  for(let attempt=0;attempt<2;attempt++) {
    const {stdout}=await execute(sandbox,['-p',policy,local.bin,'debug','models'],options)
    if(existsSync(join(local.profile,'models_cache.json')))return codexGroups(JSON.parse(stdout))
  }
  throw Error('Codex CLI 未取得当前账号的模型清单')
})
export const codexEffort=effort=>effort===null?[]:['-c','model_reasoning_effort='+JSON.stringify(effort)]
export function codexFlags(effort) {
  return [...codexEffort(effort),'-c','project_doc_max_bytes=0','-c','web_search="disabled"',
    '-c','agents.max_depth=0','-c','agents.max_threads=1',
    ...disabled.flatMap(k=>['--disable',k]),'--enable','skip_host_skill_discovery']
}
export async function askAstra(model,request,signal,role,{effort,session}={}) {
  const {prompt,validate}=consumeAdvisory(request,role,'codex-cli',model,effort)
  choiceKey('codex-cli',model,effort)
  if(session) {
    const result=await session.call(model,effort,prompt,signal,validate)
    return {text:result.text,requestModel:model,requestSource:'codex-cli',requestEffort:effort,
      usage:result.usage}
  }
  return isolated(signal,async(local,options)=>{
    const {bin,cwd,profile}=local
    const flags=codexFlags(effort)
    await inspect(local,model,prompt,flags,options,effort)
    signal.throwIfAborted()
    validate()
    // Link the CLI's own login only after the offline check. The link lives in
    // its private profile, outside the working root. Never read or copy tokens.
    const login=linkLogin(profile)
    const args=['-p',publicSandbox(local,login),bin,'exec','--ignore-user-config','--ephemeral','--skip-git-repo-check',
      '--json','-m',model,'-s','read-only',...flags,'-C',cwd,'-']
    const job=execute(sandbox,args,options)
    job.child.stdin.on('error',()=>{})
    job.child.stdin.end(prompt)
    const {stdout}=await job
    const events=stdout.split('\n').filter(s=>s.startsWith('{')).map(s=>JSON.parse(s))
    const end=events.at(-1)
    const text=events.findLast(e=>e.type==='item.completed' && e.item?.type==='agent_message')?.item.text
    if (end?.type!=='turn.completed'||!text ||
        events.some(e=>e.item && !['reasoning','agent_message','error'].includes(e.item.type))) throw Error('Codex CLI 未完成纯文本调用')
    const argv=job.child.spawnargs
    return {text,requestModel:argv[argv.indexOf('-m')+1],requestSource:'codex-cli',
      requestEffort:effort===null?null:JSON.parse(argv.find(x=>x.startsWith('model_reasoning_effort=')).split('=')[1]),inspected:true,
      usage:{input:end.usage?.input_tokens,output:end.usage?.output_tokens}}
  })
}

