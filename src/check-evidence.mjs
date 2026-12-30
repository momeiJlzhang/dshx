// Observe existing, authorised tools only. No shell launch or replay.
// Keep test output, command arguments and candidate JSON inside this turn.
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {guardedFile} from './result-evidence.mjs'
const digest=s=>createHash('sha256').update(s).digest('hex')
const signed=new WeakSet()
const scopes=['normal','boundary','empty','duplicate','order','error','concurrency','mutation','aggregate','filter','random','large','precision','structure','consistency']
const codes=new Set(scopes)
export const checkNote='若用户允许在本地验证且任务涉及文件，按权限运行有意义的本地测试，禁止额外联网、安装或扩大读取范围。已有测试优先。自测用独立的 bash 工具，写完文件后另一步实际载入目标，使用断言检查关键条件和边界，失败必须如实返回错误。仅在所有断言确实通过后，由测试程序单独打印一行 DSHX_TEST_OK 加用空格分开的已测范围（可选 '+scopes.join(' ')+'）。对于读取文件计算后交付 JSON 的任务，在同一断言程序额外打印一行 DSHX_RESULT 加实际计算的单行 JSON 供本机比对。不要仅打印标记，不要在最终答复中包含这些标记。不要为验收额外产生文件，避免编译缓存。用户禁止工具时不执行任何命令。'
function fileKey(dir,target){
  if(!target)return null
  try{return digest(guardedFile(dir,target))}catch{return null}
}
function jsonValue(s){
  try {const v=JSON.parse(s);if(v&&typeof v==='object')return v}catch{}
}
function freeze(rows){
  const result=Object.freeze(rows.map((row,i)=>Object.freeze({id:i+1,...row})))
  signed.add(result)
  return result
}
export function issued(rows){return signed.has(rows)}
export function createCheckLog(cwd,target){
  const calls=new Map(),history=[]
  function start(msg){
    if(!Array.isArray(msg?.content))return
    for(const c of msg.content){
      if(c.type!=='tool-call'||c.name!=='bash'||!c.id||calls.has(c.id))continue
      const args=typeof c.arguments==='string'?jsonValue(c.arguments):c.arguments
      const command=args?.command
      if(typeof command!=='string'||command.length>65536)continue
      const suite=/(?:^|\s)(?:pytest|unittest|vitest|jest|mocha|go test|cargo test|node --test|npm test|pnpm test)\b/m.test(command)
      const assertions=/\b(?:assert(?:Equal|True|False|Raises|NotEqual|DeepEqual)?\b|expect\s*\(|raise\s+AssertionError\b|throw\s+(?:new\s+)?Error\b)/m.test(command)
      const interpreter=/(?:^|[\s/])(?:python(?:3(?:\.\d+)?)?|node|ruby|deno|bun)(?:\s|$)/m.test(command)
      if(!suite&&!(assertions&&interpreter))continue
      if(/(?:^|[;&|]\s*|\n)\s*(?:echo|printf)\b[^\n]*DSHX_TEST_OK|\|\|\s*(?:true|:|exit\s+0)\b|\bpython3?\s+-[A-Za-z]*O/.test(command))continue
      const key=fileKey(cwd,target)
      if(target&&!key)continue
      const stem=target?.split('/').at(-1)?.replace(/\.[^.]+$/,'')
      if(target&&!suite&&(!stem||!command.includes(stem)))continue
      calls.set(c.id,{key,suite,assertions,commandHash:digest(command),reported:command.includes('DSHX_TEST_OK')})
      if(calls.size>40)calls.delete(calls.keys().next().value)
    }
  }
  function finish(msg){
    const row=calls.get(msg?.toolCallId)
    if(!row)return
    calls.delete(msg.toolCallId)
    if(!Array.isArray(msg.content)||fileKey(cwd,target)!==row.key)return
    const body=msg.content.filter(x=>x.type==='text'&&typeof x.text==='string').map(x=>x.text.slice(-16000)).join('\n').slice(-16000)
    const lines=body.split(/\r?\n/).map(x=>x.trim())
    const marker=lines.find(line=>/^DSHX_TEST_OK(?: [a-z_ -]+)?$/i.test(line))
    const failed=Boolean(msg.isError)||/(?:^|\n)\s*(?:AssertionError\b|Traceback \(most recent call last\)|ERR_ASSERTION|[1-9]\d* failed\b|# fail [1-9])/i.test(body)
    const native=row.suite&&/(?:\b[1-9]\d* passed\b|(?:^|\n)OK\b|# pass [1-9]|[1-9]\d* passing\b|(?:^|\n)ok\s+\S+)/i.test(body)
    const signal=row.assertions&&row.reported&&marker
    if(!failed&&!native&&!signal)return
    const tags=signal?Array.from(new Set(marker.toLowerCase().split(/\s+/).filter(s=>codes.has(s)))):[]
    const json=lines.filter(t=>t.startsWith('DSHX_RESULT '))
    const computed=!failed&&signal&&json.length===1?jsonValue(json[0].slice(12)):undefined
    history.push({key:row.key,commandHash:row.commandHash,outputHash:digest(body),kind:row.suite?'suite':'assertions',
      status:failed?'error':'ok',tags:Object.freeze(tags),computed})
    if(history.length>8)history.shift()
  }
  function collect(snapshot,text){
    const report=[],audit=[]
    if(snapshot.hardFailure)report.push({kind:'jsonSyntax',status:'error'})
    const value=snapshot.kind==='json'?jsonValue(text):undefined
    if(value)report.push({kind:'jsonSyntax',status:'ok',root:Array.isArray(value)?'array':'object',size:Object.keys(value).length})
    // A test concerns this exact output if the named file is unchanged, or
    // if the computed value printed by that same process equals the answer.
    for(const row of history.filter(t=>target?t.key===snapshot.key:!!value&&!!t.computed).slice(-3)){
      const bound=target?'fileDigest':isDeepStrictEqual(row.computed,value)?'sameJSON':'differentJSON'
      report.push({kind:row.kind,status:row.status,bound,scope:row.tags})
      audit.push({id:report.length,commandHash:row.commandHash,outputHash:row.outputHash})
    }
    return {checks:freeze(report),audit}
  }
  return {start,finish,collect}
}

