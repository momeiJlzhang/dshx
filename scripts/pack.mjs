// Build from the same explicit list that the installer snapshots. Nothing is
// copied from ~/.dsh, a checkout's dependencies or previous build outputs.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtimeFiles,installerFiles } from '../src/daily-install.mjs'

const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)))
const sha=data=>createHash('sha256').update(data).digest('hex')
function source(name) {
  const path=join(root,name)
  const stat=lstatSync(path)
  if(!stat.isFile()||stat.nlink!==1||realpathSync(path)!==path)throw Error('拒绝链接或非普通文件 '+name)
  return readFileSync(path)
}

function pack(out) {
  const {version}=JSON.parse(source('package.json'))
  if(!/^\d+\.\d+\.\d+(?:-local\.\d+)?$/.test(version)||version!==JSON.parse(source('plugin/role-controls/package.json')).version)
    throw Error('请核对插件与项目版本号')
  const folder='DSHX-Plugin-'+version
  const filename='dshx-plugin-'+version+'-macos.zip'
  const archive=join(out,filename),checksum=archive+'.sha256'
  mkdirSync(out,{recursive:true})
  if(existsSync(archive)||existsSync(checksum))throw Error('该版本已存在，请指定新的输出目录或版本号')
  const temp=mkdtempSync(join(out,'.dshx-package-'))
  try {
    const bundle=join(temp,folder)
    const assets=[...runtimeFiles,...installerFiles].sort()
    const create=(name,data)=>{
      const path=join(bundle,name)
      mkdirSync(dirname(path),{recursive:true})
      writeFileSync(path,data,{flag:'wx'})
      chmodSync(path,name.endsWith('.command')?0o755:0o644)
      utimesSync(path,946684800,946684800)
    }
    const sums=assets.map(name=>{
      const data=source(name.includes('/')?name:'installer/'+name)
      create(name,data)
      return sha(data)+'  '+name+'\n'
    })
    create('SHA256SUMS',sums.join(''))
    const files=[...assets,'SHA256SUMS'].map(name=>folder+'/'+name)
    const zip=join(temp,filename)
    execFileSync('/usr/bin/zip',['-q','-X',zip,...files],{cwd:temp,env:{TZ:'UTC',LC_ALL:'C',COPYFILE_DISABLE:'1'}})
    const hash=sha(readFileSync(zip))
    writeFileSync(zip+'.sha256',hash+'  '+filename+'\n',{flag:'wx'})
    linkSync(zip,archive)
    try { linkSync(zip+'.sha256',checksum) }
    catch (error) { rmSync(archive);throw error }
    return {version,archive,checksum,sha256:hash,files:files.length}
  } finally { rmSync(temp,{recursive:true,maxRetries:3}) }
}

try {
  if(process.argv.length>3)throw Error('用法 node scripts/pack.mjs [输出目录]')
  console.log(JSON.stringify(pack(resolve(process.argv[2]??join(root,'交付')))))
} catch (error) {
  console.error(error.message)
  process.exitCode=1
}
