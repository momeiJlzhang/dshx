// Local-only capture. No discovery, shell execution, remote file access or tests.
// Only explicit, relative text outputs under the original workspace can be read.
import {createHash} from 'node:crypto'
import {constants,openSync,readFileSync,closeSync,fstatSync,realpathSync,lstatSync} from 'node:fs'
import {isAbsolute,join,sep,resolve} from 'node:path'
import {assertPersonalWorkspace} from './project-boundary.mjs'
const limit=65536
const fragmentWindow=12000
const known=new WeakSet()
const hash=data=>createHash('sha256').update(data).digest('hex')
const fail=()=>{throw Error('无法取得可核对的本轮交付')}
const allowed=/^(?:[\p{L}\p{N}_-]+\/){0,6}[\p{L}\p{N}_-][\p{L}\p{N}._-]{0,88}\.(?:py|cjs|mjs|js|ts|jsx|tsx|sql|go|rs|java|cpp|md|txt|css|html|json|csv|yml|yaml)$/iu
const sensitive=/(?:credential|secret|password|passwd|token|session|keychain|private.?key|[._-]env\b|\.pem\b|auth\.json|id_rsa|\.git\b)/i
export function requestedTarget(request) {
  if(/(?:(?:不得|禁止|不要|不允许|不|无需)(?:调用|使用|读取|查看|访问|打开)(?:任何|本地|外部)?(?:工具|文件|目录)|(?:no|without|do not use) (?:files|tools))/iu.test(request))return null
  const matches=[...request.matchAll(/(?:(?:只|仅)?(?:新增或修改|修改或新增|修改|创建|新增|写入文件|写入|保存到|输出到|修复|完成)|\b(?:edit|modify|write|create)(?: only)?\b)\s*[：:]?\s*[\x60"']?([^\s，。、：；！？,;！\x60"'()（）]+)/igu)]
  const unique=[...new Set(matches.map(x=>x[1].replace(/^\.\//,'').replace(/\.$/,'')).filter(v=>allowed.test(v)))]
  if(unique.length===1&&!sensitive.test(unique[0]))return unique[0]
  return null
}
export function guardedFile(root,name) {
  if(!root||!isAbsolute(root)||!allowed.test(name)||sensitive.test(name))fail()
  const dir=realpathSync(root),path=join(dir,name)
  if(!path.startsWith(dir+sep)||resolve(dir,name)!==path)fail()
  assertPersonalWorkspace(dir)
  let p=dir
  for(const part of name.split('/')){
    p=join(p,part)
    const s=lstatSync(p)
    if(s.isSymbolicLink()||(p!==path&&!s.isDirectory()))fail()
  }
  const original=lstatSync(path)
  if(!original.isFile()||original.nlink!==1||original.size>limit||realpathSync(path)!==path)fail()
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat=fstatSync(fd)
    if(!stat.isFile()||stat.nlink!==1||stat.ino!==original.ino||stat.dev!==original.dev||stat.size>limit)fail()
    const bytes=readFileSync(fd)
    if(bytes.length!==stat.size||bytes.includes(0))fail()
    const text=bytes.toString('utf8')
    if(text.includes('\ufffd'))fail()
    return text
  }finally{closeSync(fd)}
}
const hide=/(?:password|secret|credential|access.?key|token|api.?key|session|cookie|phone|mobile|address|email|private|user.?id|person|people|name|member|账号|密码|姓名|工号|地址|密钥|手机|证件|人员|联系人)/iu
function fields(value) {
  if(!value||typeof value!=='object')return []
  return Object.entries(value).slice(0,42).flatMap(([k,v])=>{
    if(!/^[\p{L}_][\p{L}\d_]{0,36}$/u.test(k)||hide.test(k))return []
    function project(x,depth=0) {
      if(x===null||typeof x==='boolean')return x
      if(typeof x==='number')return Number.isFinite(x)&&Math.abs(x)<1e8?x:'数值已隐藏'
      if(typeof x==='string')return /^(?:[A-Za-z][A-Za-z_]{0,23}|\d{1,2}:\d{2}|[A-Za-z]\d{1,3}|周[一二三四五六日])$/u.test(x)&&!hide.test(x)?x:'字符串已隐藏'
      if(depth>1)return '省略'
      if(Array.isArray(x))return x.length<=16?x.map(y=>project(y,depth+1)):'数组长度 '+x.length
      return Object.fromEntries(Object.entries(x).slice(0,10).filter(([id])=>/^[A-Za-z_]{1,22}$/.test(id)&&!hide.test(id)).map(([id,y])=>[id,project(y,depth+1)]))
    }
    return [k+' = '+JSON.stringify(project(v))]
  })
}
// Treat composite SQL joins as a unit and retain repeated clauses. Each
// evidence item is a contiguous substring, never reconstructed code.
function sqlParts(text){
  const re=/\b(?:SELECT|FROM|WHERE|HAVING|ORDER\s+BY|GROUP\s+BY|UNION(?:\s+ALL)?|(?:(?:(?:LEFT|RIGHT|FULL)(?:\s+OUTER)?|INNER|CROSS|NATURAL)\s+)?JOIN)\b/giu
  const starts=[0,...Array.from(text.matchAll(re),m=>m.index).filter(i=>i>0),text.length]
  return starts.slice(0,-1).flatMap((a,i)=>windows(text.slice(a,starts[i+1])))
}
function codeParts(text){
  const lines=text.split('\n').filter(line=>line.trim())
  if(lines.length<=8)return lines
  return windows(text)
}
function windows(text,max=fragmentWindow){
  const out=[];let buf=''
  for(const line of text.split('\n')){
    const next=buf?buf+'\n'+line:line
    if(buf&&next.length>max){out.push(buf);buf=line}
    else if(!buf&&line.length>max){
      for(let i=0;i<line.length;i+=max)out.push(line.slice(i,i+max))
      buf=''
    }else buf=next
  }
  if(buf)out.push(buf)
  return out
}
function parts(text,kind,sql) {
  if(kind==='json')return fields(JSON.parse(text))
  const lines=kind==='file'?(sql?sqlParts(text):codeParts(text)):windows(text)
  return lines.map(x=>x.trim()).filter(x=>x.length>=4).slice(0,64)
}
export function captureResult({cwd,target,text,jsonOnly,ok=0,errors=0}) {
  const body=target?guardedFile(cwd,target):text
  if(typeof body!=='string'||!body.trim()||body.length>limit)fail()
  let kind=target?'file':'text',hardFailure=''
  if(!target&&(jsonOnly||/^\s*[\[{]/.test(body))){
    try {const v=JSON.parse(body); if(v&&typeof v==='object')kind='json';else if(jsonOnly)hardFailure='JSON 类型不符'}
    catch{if(jsonOnly)hardFailure='JSON 解析失败'}
  }
  const key=hash(body)
  const rows=hardFailure?[hardFailure]:parts(body,kind,target&&/\.sql$/i.test(target))
  const result=Object.freeze({kind,hardFailure,key,ok,errors,rows:Object.freeze(rows),length:body.trim().length,
    unchanged:()=>!target||key===hash(guardedFile(cwd,target))})
  known.add(result)
  return result
}
export function snapshotOk(x){return known.has(x)&&x.unchanged()}
