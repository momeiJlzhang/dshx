import {createCheckLog} from './check-evidence.mjs'
import {captureResult,snapshotOk} from './result-evidence.mjs'
import { askAstra,createAstraSessionManager } from './codex-cli.mjs'
import { askAgy } from './agy.mjs'
import { abstractionPrompt,readSelection,fastBrief,problemCode,selectorPrompt,selectResult,parseVerdict,authorizeAdvisors,parseAdvice,maxAbstractReply,AdvisoryBoundaryError } from './daily-public.mjs'
import { roles,publicRoles } from './roles.mjs'
import { senderRoute } from './model-catalog.mjs'

// Only the DSH execution model used for private analysis may process the
// private notes. Advisors receive only the compiled brief: a vocabulary-built
// question plus optional validated code or document sections. No session,
// history, tools or attachments are passed to any auxiliary call. Sections
// cross only as sanitized data.
async function internal(llm,item,prompt,signal,limit=3600) {
  const {provider,model,effort}=item
  if(item.source!=='dsh'||!senderRoute({provider,model,reasoningEffort:effort}))throw new AdvisoryBoundaryError('非本机可用模型')
  const prepared=await llm.prepareCall({provider,model,reasoningEffort:effort},signal)
  signal.throwIfAborted()
  const config=prepared.config
  if(config.provider!==provider||config.model!==model||config.reasoningEffort!==effort)throw new AdvisoryBoundaryError('路由不符')
  let text='',end
  const request={...config,signal,messages:[{role:'user',content:[{type:'text',text:prompt}]}],tools:[]}
  for await(const chunk of prepared.stream(request)){
    signal.throwIfAborted()
    if(chunk.type==='text-delta')text+=chunk.text
    if(chunk.type==='finish')end=chunk.reason.kind
    if(text.length>limit||chunk.type==='tool-call-delta'||chunk.blockType==='tool-call'||chunk.block?.type==='tool-call')throw Error('响应异常')
  }
  if(end!=='stop')throw Error('请求未完成')
  return {text,requestSource:'dsh',requestModel:model,requestEffort:effort}
}

// External adapters accept only single-use, role-bound requests.
export async function advise(role,item,signal,llm,request,proof,options={}) {
  if(!Object.hasOwn(roles,role)||item.source==='dsh'&&!publicRoles.includes(role))throw new AdvisoryBoundaryError('无效角色')
  const reply=item.source==='dsh'?await internal(llm,item,request,signal):
    item.source==='codex-cli'?await askAstra(item.model,request,signal,role,{effort:item.effort,session:options.session}):
    item.source==='agy'?await askAgy(item,request,signal,role):null
  if(!reply||reply.requestModel!==item.model||reply.requestSource!==item.source||
    reply.requestEffort!==item.effort)throw new AdvisoryBoundaryError('路由不符')
  return role==='review'?parseVerdict(reply.text,proof):parseAdvice(role,reply.text)
}

async function summarize(llm,item,context,signal,guard,receipt) {
  const stop=AbortSignal.any([signal,AbortSignal.timeout(90000)])
  if(!Object.values(context).some(Boolean))throw Error('没有本轮依据')
  const trace=receipt.briefTrace=[]
  for(let attempt=0;attempt<2;attempt++){
    guard()
    stop.throwIfAborted()
    try{
      const prompt=abstractionPrompt(context,attempt===1)
      const reply=await internal(llm,item,prompt,stop,maxAbstractReply)
      stop.throwIfAborted()
      guard()
      const {brief,inputs}=readSelection(reply.text,context)
      trace.push('accepted')
      receipt.inputs=inputs
      return brief
    }catch(error){
      const code=stop.aborted?'cancelled':problemCode(error)
      trace.push(code)
      if(code!=='schema'||attempt!==0)throw error
    }
  }
}

// Only independent classification / excerpt selection can use low. Preserve
// the selected role provider, model and all four role depths without mutation.
export function auxiliaryRoute(reader,catalog) {
  const low=Object.values(catalog).find(c=>c.source==='dsh'&&c.provider===reader.provider&&c.model===reader.model&&c.effort==='low')
  return low&&['max','high'].includes(reader.effort)?low:reader
}
export function prepareAdvice({items,reader,signal,llm,context,receipt,check,reviewCheck=check,invoke=advise,onResult,fastPath=false,deterministicSelection=false,skipPlan=false,sessionFactory=createAstraSessionManager}) {
  const cancel=new AbortController()
  const reviewCancel=new AbortController()
  const alive=AbortSignal.any([signal,cancel.signal])
  const reviewAlive=AbortSignal.any([cancel.signal,reviewCancel.signal])
  let fatal,brief,launched,reviewed=false,externalSession
  function revoke(){
    fatal??=new AdvisoryBoundaryError('任务授权、工作区或模型来源发生变化，已停止调度。')
    reviewCancel.abort(fatal)
    cancel.abort(fatal)
    throw fatal
  }
  function guard(){
    alive.throwIfAborted()
    try {check()}catch{revoke()}
  }
  const report=(key,status)=>{receipt.calls[key].status=status}
  const started=new Promise(resolve=>{launched=resolve})
  async function bounded(signal,fn,activeGuard=guard){
    signal.throwIfAborted()
    let abort
    try {
      const interrupted=new Promise((_,reject)=>{
        abort=()=>reject(signal.reason)
        signal.addEventListener('abort',abort,{once:true})
      })
      const result=await Promise.race([fn(),interrupted])
      signal.throwIfAborted()
      activeGuard()
      return result
    }finally{if(abort)signal.removeEventListener('abort',abort)}
  }
  async function work(role,request,proof,activeSignal=alive,activeGuard=guard) {
    const item=items[role]
    const deep=['max','ultra'].includes(item.effort)
    const budget=role==='plan'?(deep?300000:240000):(deep?270000:180000)
    const stop=AbortSignal.any([activeSignal,AbortSignal.timeout(budget)])
    try {
      activeGuard()
      report(role,'running')
      const session=item.source==='codex-cli'?(externalSession??=sessionFactory()):undefined
      const result=await bounded(stop,()=>invoke(role,item,stop,item.source==='dsh'?llm:undefined,request,proof,{session}),activeGuard)
      if(role==='review')return result
      report(role,'done')
      receipt[role]=result
      onResult?.(role,result)
    } catch(error) {
      if(!(role==='review'&&receipt.calls.review?.audit?.phase==='stale'))report(role,activeSignal.aborted?'cancelled':'failed')
      if(!activeSignal.aborted&&!stop.aborted&&error instanceof AdvisoryBoundaryError)revoke()
      activeGuard()
      throw Error(roles[role]+'建议未取得')
    }
  }
  async function prepare(){
    receipt.abstraction='running'
    try {
      guard()
      const fast=fastPath?fastBrief(context):null
      brief=fast?fast.brief:await summarize(llm,reader,context,alive,guard,receipt)
      guard()
      receipt.question=brief.question
      receipt.snippets=brief.snippets??[]
      if(fast){receipt.inputs=fast.inputs;receipt.briefTrace=['fast-local']}
      receipt.abstraction='done'
    } catch {
      receipt.abstraction=alive.aborted?'cancelled':'failed'
      throw Error('DSH 未能生成符合要求的通用问题。未发送给顾问，未进入执行。可关闭调度后由 DSH 处理。')
    } finally {context=null}
    if(skipPlan||items.plan?.unavailable){
      guard()
      receipt.dispatch=Object.values(items).some(item=>item.source!=='dsh'&&!item.unavailable)?'automatic':'internal'
      if(receipt.calls.plan)receipt.calls.plan.status='skipped'
      launched(true)
      return {question:brief.question}
    }
    let requests
    try {
      requests=authorizeAdvisors(brief,items,alive,guard)
      receipt.dispatch=Object.values(items).some(item=>item.source!=='dsh')?'automatic':'internal'
    } catch {
      receipt.dispatch='blocked'
      throw Error('任务状态或模型来源已变化。未发出顾问请求，未进入执行。')
    }
    launched(true)
    const keys=Object.keys(requests)
    const results=await Promise.allSettled(keys.map(role=>work(role,requests[role])))
    guard()
    const failed=keys.filter((_,i)=>results[i].status==='rejected')
    return failed.length?{error:Error('部分顾问未完成'),failed}:{question:brief.question}
  }
  // Bound to a single final candidate, outside the tool loop. Only the
  // execution model sees privately held source material for selection.
  async function review(final,{detached=false}={}){
    if(reviewed||!brief)throw new AdvisoryBoundaryError('验收阶段无效')
    reviewed=true
    if(items.review?.unavailable){
      if(receipt.calls.review)receipt.calls.review.status='skipped'
      return {ok:true}
    }
    const revSignal=detached?reviewAlive:alive
    const revGuard=detached?()=>{
      revSignal.throwIfAborted()
      try {reviewCheck()}catch{revoke()}
    }:guard
    revGuard()
    const audit=receipt.calls.review.audit={at:Date.now(),phase:'capture',aux:reader.effort}
    try {
      const snapshot=captureResult(final)
      Object.assign(audit,{kind:snapshot.kind,digest:snapshot.key,ok:snapshot.ok,errors:snapshot.errors,phase:'select'})
      const local=(final.testLog??createCheckLog()).collect(snapshot,final.text)
      audit.phase='filter'
      let proof
      if(deterministicSelection){
        // evidenceMenu and selectResult already perform the safety and size
        // checks. Selecting all bounded safe observations avoids a second
        // low-effort model turn and gives the verifier more surrounding context.
        audit.selection='deterministic-all'
        proof=selectResult(snapshot,'{"all":true}',local?.checks,brief)
      }else{
        const prompt=selectorPrompt(brief,snapshot)
        const selecting=AbortSignal.any([revSignal,AbortSignal.timeout(60000)])
        const selection=await bounded(selecting,()=>internal(llm,reader,prompt,selecting,640),revGuard)
        proof=selectResult(snapshot,selection.text,local?.checks,brief)
      }
      if(local){receipt.localChecks=local.checks;receipt.localTrace=local.audit}
      audit.inputs=proof.inputCount
      audit.checks=proof.checks?.length??0
      audit.selected=proof.observations.length
      receipt.checked=proof.observations
      revGuard()
      const validate=()=>{revGuard();if(!snapshotOk(snapshot))throw Error('结果已变化')}
      const request=authorizeAdvisors(brief,items,revSignal,validate,proof).review
      audit.phase='review'
      audit.sentAt=Date.now()
      const verdict=await work('review',request,proof,revSignal,revGuard)
      audit.phase='recheck'
      validate()
      if(!verdict||!['pass','fail','unknown'].includes(verdict.verdict)||!verdict.refs?.length||!verdict.text)throw Error()
      audit.refs=verdict.refs
      audit.inputRefs=verdict.inputRefs??[]
      audit.testRefs=verdict.testRefs??[]
      audit.verdict=verdict.verdict
      audit.phase='complete'
      receipt.review=verdict.text
      report('review','done')
      return {ok:true}
    }catch(error){
      if(receipt.calls.review?.audit?.phase!=='stale')report('review',revSignal.aborted?'cancelled':'failed')
      if(!revSignal.aborted&&error instanceof AdvisoryBoundaryError)revoke()
      revGuard()
      return {ok:false}
    }finally{
      audit.end=Date.now()
      if(detached)dispose()
      // Otherwise the shared external session can still carry the plan turn.
      // Cleanup belongs to the run owner after all advice settles, or to abort().
    }
  }
  const dispose=()=>{externalSession?.close();externalSession=undefined}
  const result=prepare().catch(error=>{cancel.abort();return {error}}).finally(()=>{
    launched(false)
    if(alive.aborted||!brief)dispose()
  })
  return {result,started,review,guard,
    abort:()=>{reviewCancel.abort();cancel.abort();dispose()},
    abortReview:()=>{reviewCancel.abort();dispose()},
    detach:()=>externalSession?.detach?.(),
    dispose}
}
