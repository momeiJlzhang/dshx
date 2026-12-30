// Manage only our native preset and its controls. Neither the application bundle nor
// the generated cordis.yml and package.json are installation targets.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'
import { installation } from './runtime.mjs'
import { dailyPreset, presetKey, presetLabel, controlsKey, previousDescription, fixedDescription, previewDescription } from './daily-preset.mjs'

const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const supported = ['0.3.0-rc.2','0.3.0-rc.3']
export function checkDesktopVersion(version) {
  if (!supported.includes(version)) {
    throw new Error('本机原生 App 为 '+version+'，调度适配只验证过 '+supported.join('、')+'。未改动配置。')
  }
}

// Only runtimeFiles enter the active plugin snapshot. Installer utilities
// stay in the ZIP and never load into a daily conversation.
export const runtimeFiles=Object.freeze([
  'plugin/orchestrator.mjs','plugin/role-controls/client.js','plugin/role-controls/host.mjs',
  'plugin/role-controls/package.json','plugin/role-controls/preferences.mjs','plugin/role-controls/daily.mjs',
  'src/check-evidence.mjs','src/result-evidence.mjs',
  'src/daily-advisors.mjs','src/daily-public.mjs','src/roles.mjs','src/model-catalog.mjs',
  'src/model-discovery.mjs','src/codex-cli.mjs','src/agy.mjs','src/project-boundary.mjs','src/strategy.mjs'
])
export const installerFiles=Object.freeze([
  'scripts/daily.mjs','src/daily-install.mjs','src/daily-preset.mjs','src/runtime.mjs',
  'Install.command','Uninstall.command','README.txt'
])
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const write=(file,body)=>writeFileSync(file,body,{flag:'wx',mode:0o600,flush:true})

function check(file,directory=false,privateOnly=true) {
  const st=lstatSync(file)
  if (realpathSync(file)!==file || st.uid!==process.getuid() || (st.mode & (privateOnly?0o077:0o022)) ||
      !(directory ? st.isDirectory() : st.isFile() && st.nlink===1)) {
    throw Error('路径、所有者或权限异常，已停止操作 '+file)
  }
}
function make(dir) {
  if (!existsSync(dir)) mkdirSync(dir,{mode:0o700})
  check(dir,true)
}
function read(file) {
  check(file)
  return readFileSync(file)
}
function snapshot(base,create) {
  const contents=runtimeFiles.map(path=>[path,readFileSync(join(root,path))])
  const id=sha(JSON.stringify(contents.map(([path,bytes])=>[path,sha(bytes)])))
  const target=join(base,id)
  if (create && !existsSync(target)) {
    make(base)
    const temp=mkdtempSync(join(base,'.install-'))
    try {
      for (const [name,bytes] of contents) {
        const out=join(temp,name)
        make(dirname(out))
        write(out,bytes)
      }
      renameSync(temp,target)
    } finally { rmSync(temp,{recursive:true,force:true}) }
  }
  const verify=()=>{
    check(base,true)
    check(target,true)
    for (const [name,bytes] of contents) {
      check(dirname(join(target,name)),true)
      if (!read(join(target,name)).equals(bytes)) throw Error('调度插件快照与本地版本不一致，已停止操作')
    }
  }
  return {plugin:join(target,'plugin/orchestrator.mjs'),verify}
}
function parse(yaml,bytes) {
  try {
    const doc=yaml.parseDocument(bytes.toString('utf8'),{logLevel:'silent',uniqueKeys:true})
    if (doc.errors.length || doc.warnings.length || !yaml.isSeq(doc.contents)) throw Error()
    const rows=doc.toJS({maxAliasCount:0})
    if (!rows.every(row=>row && typeof row==='object' && !Array.isArray(row))) throw Error()
    return {doc,rows}
  } catch { throw Error('桌面补丁格式无法安全解析，已保留原文件') }
}

function inspect(rows,base) {
  const hits=[],controls=[]
  for (const [i,row] of rows.entries()) {
    const entries=Array.isArray(row.insert) ? row.insert : [row]
    for (const [j,entry] of entries.entries()) {
      if (entry?.id===controlsKey || entry?.name==='dshx-role-controls' ||
          (typeof entry?.name==='string' && entry.name.startsWith(base+'/') && entry.name.endsWith('/role-controls/host.mjs'))) {
        controls.push({i,j,entry})
      }
      if (entry?.id===presetKey || entry?.id==='dshx-orchestrator' ||
          (entry?.name==='@deepseek-ai/dsh-agent-preset' && (entry.config?.id==='dshx' || entry.config?.name===presetLabel))) {
        hits.push({i,j,entry})
      }
    }
  }
  if (!hits.length && !controls.length) return null
  if (hits.length!==1 || controls.length>1) throw Error('发现同名或不完整的模型分工配置，已保留原配置')
  const {i,j,entry}=hits[0]
  const plugin=entry.config?.plugins?.at?.(-1)?.name
  const managed=typeof plugin==='string' && dirname(dirname(dirname(plugin)))===base &&
    /\/[a-f0-9]{64}\/plugin\/orchestrator\.mjs$/.test(plugin)
  const expected=managed&&dailyPreset(plugin).insert[0]
  if(managed&&[previousDescription,fixedDescription,previewDescription].includes(entry.config.description))expected.config.description=entry.config.description
  if (!managed || Object.keys(rows[i]).length!==1 || !Array.isArray(rows[i].insert) ||
      !equal(entry,expected)) throw Error('发现同名或已自定义的预设，已保留原配置')
  const control=controls[0]
  if (control && (control.i!==i || !equal(control.entry,dailyPreset(plugin).insert[1]))) {
    throw Error('发现已自定义的模型分工，已保留原配置')
  }
  return {i,j,control,plugin}
}

function detach(yaml,parsed,found,prior) {
  const {doc,rows}=parsed,{i,j,control}=found
  const expected=structuredClone(rows)
  const indices=control?[j,control.j].sort((a,b)=>b-a):[j]
  if (rows[i].insert.length===indices.length) {
    expected.splice(i,1)
    doc.delete(i)
  } else {
    for (const pos of indices) {
      expected[i].insert.splice(pos,1)
      doc.deleteIn([i,'insert',pos])
    }
  }
  // A settings save may have reformatted the file or added unrelated entries.
  if (existsSync(prior)) {
    const old=read(prior)
    if (equal(parse(yaml,old).rows,expected)) return old
  }
  const body=Buffer.from(doc.toString({lineWidth:0}))
  if (!equal(parse(yaml,body).rows,expected)) throw Error('保留原有设置失败，已停止操作')
  return body
}

function remember(file,bytes) {
  if (!existsSync(file)) write(file,bytes)
  if (!read(file).equals(bytes)) throw Error('备份校验失败，已取消写入')
}

export function dailyInstall(action='status',{home=homedir()}={}) {
  if (!['status','install','remove'].includes(action)) throw Error('可用操作为 status、install、remove')
  const dsh=join(home,'.dsh'),base=join(dsh,'dshx-daily')
  const file=join(dsh,'profiles/desktop/cordis.patch.yml')
  check(dsh,true)
  check(join(dsh,'profiles'),true,false)
  check(dirname(file),true)
  const before=read(file)
  const yaml=createRequire(installation().bin)('yaml')
  const parsed=parse(yaml,before)
  const found=inspect(parsed.rows,base)
  const result=(status,extra={})=>({status,changed:false,preset:presetLabel,file,...extra})
  if (!found && action!=='install') return result('absent')
  const backups=join(base,'backups')
  const prior=join(backups,sha(before)+'.yml')
  const opts={lineWidth:0}
  const current=action==='remove'?null:snapshot(base,action==='install')
  if (current && found?.plugin===current.plugin && found.control) {
    current.verify()
    return result('installed')
  }
  if (action==='status') return result('older')
  current?.verify()
  make(base)
  make(backups)
  const original=found?detach(yaml,parsed,found,prior):before
  let next=original,backup
  if (action==='install') {
    const {plugin}=current
    const {doc,rows}=parse(yaml,original)
    const row=dailyPreset(plugin)
    const expected=[...rows,row]
    // Keep every byte of the usual block-style profile including comments.
    if (!doc.contents.flow && !doc.directives?.docEnd && !doc.directives?.docEndMarker) {
      const raw=original.toString('utf8')
      next=Buffer.from(raw+(raw.endsWith('\n')?'':'\n')+yaml.stringify([row],opts))
    } else {
      doc.add(row)
      next=Buffer.from(doc.toString(opts))
    }
    if (!equal(parse(yaml,next).rows,expected)) throw Error('原配置校验失败，已取消写入')
    backup=join(backups,sha(next)+'.yml')
    remember(backup,original)
    if (found) backup=join(backups,sha(before)+'.before-upgrade.yml')
  } else {
    backup=join(backups,sha(before)+'.before-remove.yml')
  }
  remember(backup,before)
  const temp=join(dirname(file),'.dshx-'+randomUUID()+'.tmp')
  write(temp,next)
  try {
    if (!read(file).equals(before)) throw Error('DSH 正在保存设置，请稍后重试')
    renameSync(temp,file)
  } finally { rmSync(temp,{force:true}) }
  if (!read(file).equals(next)) throw Error('DSH 在安装期间更改了设置，请重新检查状态')
  return result(action==='install'?'installed':'absent',{changed:true,backup})
}
