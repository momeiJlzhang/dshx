// Honour existing protected roots without importing a planner, credentials or
// a company transport. A binding always excludes that tree from personal DSHX.
import { homedir } from 'node:os'
import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

const within = (root, path) => {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function ensure(ok) {
  if (!ok) throw new Error('公司工作区配置无效，请检查配置文件、权限和绑定目录')
}

// Recheck on every tool, step and model request. The plugin only consumes
// exclusions. It never authorizes a route based on any other binding field.
export function companyRoots() {
  const explicit=process.env.DSHX_COMPANY_CONFIG
  const file=explicit??join(homedir(),'.config','dshx','company.json')
  ensure(isAbsolute(file))
  let stat,config
  try { stat=lstatSync(file) }
  catch(error) {
    if(error.code==='ENOENT'&&explicit===undefined)return []
    throw Error('找不到公司工作区配置，已停止调用')
  }
  ensure(stat.isFile()&&(stat.uid===process.getuid()||stat.uid===0)&&!(stat.mode&0o022)&&stat.size<=128*1024)
  try { config=JSON.parse(readFileSync(file,'utf8')) }
  catch { throw Error('无法读取公司工作区配置，已停止调用') }
  ensure(config?.version===1&&Array.isArray(config.projects)&&Object.keys(config).every(k=>['version','projects'].includes(k)))
  const physical=realpathSync(file)
  return config.projects.map(item=>{
    ensure(typeof item?.root==='string'&&isAbsolute(item.root))
    let root
    try { root=realpathSync(item.root) }
    catch { throw Error('公司工作区不可访问，请核对挂载目录和配置') }
    ensure(root===item.root&&!within(root,physical))
    return root
  })
}

export function assertPersonalWorkspace(path,roots=companyRoots()) {
  const physical=realpathSync(path)
  if(roots.some(root=>within(root,physical)||within(physical,root)))
    throw Error('个人调度不可操作公司工作区。')
}

export const skillBoundaryError='个人技能目录涉及公司工作区或路径不可核验，请分开配置后重试'
export function assertPersonalSkills(entries,roots=companyRoots()) {
  if (!roots.length) return
  for (const {path} of entries) {
    if (path==null) continue
    try {
      if (isAbsolute(path)) {
        const physical=realpathSync.native(path)
        if (!roots.some(root=>within(root,path)||within(root,physical))) continue
      }
    } catch { /* Do not reveal a private path or skill name. */ }
    throw new Error(skillBoundaryError)
  }
}
