import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync,spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { runtimeFiles,installerFiles } from '../src/daily-install.mjs'
import { installation } from '../src/runtime.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const pack=join(root,'scripts/pack.mjs')
const hash=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
function fixture(t) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'dshx-user-')))
  t.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:3}))
  const env={HOME:home,TMPDIR:home,LANG:'en_US.UTF-8',PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'}
  const options={cwd:home,env,encoding:'utf8',timeout:30000,stdio:'pipe'}
  const run=(cmd,...args)=>execFileSync(cmd,args,options)
  const build=folder=>JSON.parse(run(process.execPath,pack,join(home,folder)))
  const result=build('插件 交付')
  const bundle=join(home,'DSHX-Plugin-'+result.version)
  run('/usr/bin/ditto','-xk',result.archive,home)
  return {home,bundle,run,build,result,options}
}

test('portable ZIP contains exactly the plugin, installer and checksums and never replaces a release',
  {skip:process.platform!=='darwin'},t=>{
    const {home,bundle,run,build,result}=fixture(t)
    const actual=run('/usr/bin/unzip','-Z1',result.archive).trim().split('\n')
    const expected=[...runtimeFiles,...installerFiles,'SHA256SUMS']
    assert.doesNotMatch(actual.join('\n'),/lab-|role-lab|desktop-project|desktop-lab|fixtures|rpc\.mjs/)
    for (const file of runtimeFiles) {
      assert.doesNotMatch(readFileSync(join(bundle,file),'utf8'),
        /打开隔离实验|发 7|模拟样例|launchLab|testCopy|requestRole|connectionPrompt|labInput|sampleRequests|requirePublicRequest|inspectOnly|DSHX-模型实验|预演|dry-run|仅隔离实验/,file)
    }
    assert.deepEqual(actual.sort(),expected.map(f=>'DSHX-Plugin-'+result.version+'/'+f).sort())
    assert.equal(hash(result.archive),result.sha256)
    assert.equal(build('副本').sha256,result.sha256)
    assert.throws(()=>build('插件 交付'),/已存在/)
    assert.equal(hash(result.archive),result.sha256)
    assert.equal(existsSync(join(home,'.dsh')),false)
    assert.ok(statSync(join(bundle,'Install.command')).mode&0o100)
    assert.ok(statSync(join(bundle,'Uninstall.command')).mode&0o100)
    for(const file of runtimeFiles)assert.equal(hash(join(bundle,file)),hash(join(root,file)))
    assert.doesNotMatch(actual.join('\n'),/\/(?:bin|bench|web|test|node_modules|\.local|\.dsh)\//)
    for(const folder of ['src','plugin']){
      for(const file of readdirSync(join(root,folder),{recursive:true})){
        const name=join(folder,file)
        if(statSync(join(root,name)).isFile())assert.ok(expected.includes(name),name)
      }
    }
  })

test('install, reload and remove from a clean user profile without accessing a real account',
  {skip:process.platform!=='darwin'},async t=>{
    const {home,bundle,run,options}=fixture(t)
    const runtime=installation()
    const profile=join(home,'.dsh/profiles/desktop')
    const file=join(profile,'cordis.patch.yml')
    const original='# keep my settings\n- id: ui-chat\n  config: {mode: standard}\n'
    mkdirSync(profile,{recursive:true,mode:0o700})
    writeFileSync(file,original,{mode:0o600})
    const install=join(bundle,'Install.command')
    const remove=join(bundle,'Uninstall.command')
    const status=()=>JSON.parse(run(process.execPath,join(bundle,'scripts/daily.mjs'),'status')).status
    options.env.DSHX_RUNTIME=join(runtime.bin,'../..')
    options.env.DSHX_NODE=runtime.node
    assert.equal(status(),'absent')
    assert.match(run(install),/"changed": true/)
    assert.equal(status(),'installed')
    assert.match(run(install),/"changed": false/)
    const base=join(home,'.dsh/dshx-daily')
    const installed=join(base,readdirSync(base).find(f=>/^[a-f0-9]{64}$/.test(f)))
    for (const file of runtimeFiles)assert.equal(hash(join(installed,file)),hash(join(root,file)))
    const installedFiles=readdirSync(installed,{recursive:true}).filter(f=>statSync(join(installed,f)).isFile())
    assert.deepEqual(installedFiles.sort(),[...runtimeFiles].sort())
    for (const file of runtimeFiles.filter(f=>f.endsWith('.mjs')))
      await import(pathToFileURL(join(installed,file)))
    const config=readFileSync(file,'utf8')
    assert.ok(config.includes(installed)&&!config.includes(bundle))
    assert.match(run(remove),/"status": "absent"/)
    assert.equal(readFileSync(file,'utf8'),original)
    writeFileSync(join(bundle,'src/roles.mjs'),'changed')
    const mismatch=spawnSync(install,[],options)
    assert.notEqual(mismatch.status,0)
    assert.match(mismatch.stderr,/校验失败/)
    assert.equal(readFileSync(file,'utf8'),original)
  })
