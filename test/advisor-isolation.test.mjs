import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,rmSync,realpathSync,existsSync,mkdirSync,writeFileSync,symlinkSync} from 'node:fs'
import {execFileSync,spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {verifyPublicContext,publicSandbox,codexFlags} from '../src/codex-cli.mjs'
import {captureResult} from '../src/result-evidence.mjs'
import {compileBrief,advisoryPrompt,selectResult} from '../src/daily-public.mjs'
import {stale} from './fixtures/advisory.mjs'

const brief=compileBrief(JSON.stringify(stale))
const proof=selectResult(captureResult({text:'{"total":12}'}),'{"take":[1]}')
const publicRequests=Object.fromEntries(['understand','plan','execute','review'].map(role=>[role,advisoryPrompt(role,brief,role==='review'?proof:undefined)]))

test('preflight rejects hidden instructions, extra messages, user paths and mismatched public prompts',()=>{
  const cwd='/private/tmp/dshx-public-isolated/public'
  const block=(role,text)=>({role,type:'message',content:[{type:'input_text',text}]})
  const dev=block('developer','<permissions instructions>read only</permissions instructions>')
  const env=block('user','<environment_context><cwd>'+cwd+'</cwd><root>'+cwd+'</root></environment_context>')
  const q=block('user',publicRequests.plan)
  const inspect=arr=>verifyPublicContext(arr,publicRequests.plan,cwd)
  inspect([dev,env,q])
  assert.throws(()=>verifyPublicContext([dev,dev,dev,env,q],publicRequests.plan,cwd,'gpt-6.2-astra'),/预检/)
  assert.throws(()=>verifyPublicContext([{type:'additional_tools',tools:[]},dev,dev,env,q],publicRequests.plan,cwd,'gpt-6.2-astra'),/预检/)
  for (const extra of ['<skills_instructions>','AGENTS.md','/Users/sample/Documents','/private/tmp/other','SKILL.md']) {
    assert.throws(()=>inspect([block('developer','<permissions instructions>'+extra+'</permissions instructions>'),env,q]),/预检/)
  }
  for(const bad of [[dev,env,q,block('user','data')],[dev,env,block('user',publicRequests.review)],
    [dev,env,{...q,content:[...q.content,...env.content]}],[dev,dev,q],[env,q]]) assert.throws(()=>inspect(bad),/预检/)
})

const cli=['/opt/homebrew/bin/codex','/usr/local/bin/codex'].find(p=>existsSync(p))
test('the native CLI builds only the issued context without network or login',
  {skip:process.platform!=='darwin'||!cli},t=>{
    const base=mkdtempSync('/private/tmp/dshx-offline-')
    t.after(()=>rmSync(base,{recursive:true,force:true}))
    const bin=realpathSync(cli),cwd=join(base,'public'),profile=join(base,'profile')
    mkdirSync(cwd,{mode:0o700})
    mkdirSync(profile,{mode:0o700})
    const options={cwd,env:{HOME:base,CODEX_HOME:profile,TMPDIR:base,LANG:'zh_CN.UTF-8',
      PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024}
    for(const [role,model,effort] of [['plan','gpt-6.3-astra','max'],['review','gpt-6.2-astra','high'],
      ['understand','gpt-6.3-astra','low'],['execute','gpt-6.3-astra','max']]){
      const prompt=publicRequests[role]
      const stdout=execFileSync('/usr/bin/sandbox-exec',['-p',publicSandbox({base,profile,bin}),bin,
        'debug','prompt-input','-c','model='+JSON.stringify(model),'-c','sandbox_mode="read-only"',
        ...codexFlags(effort),prompt],options)
      verifyPublicContext(JSON.parse(stdout),prompt,cwd,model,effort)
    }
  })

test('macOS blocks cross-project file reads, symlink aliases and skills during public requests',
  {skip:process.platform!=='darwin'},t=>{
    const root=mkdtempSync('/private/tmp/dshx-guard-test-')
    t.after(()=>rmSync(root,{recursive:true,force:true}))
    const base=join(root,'isolated'),profile=join(base,'profile'),bin='/bin/cat'
    const login=join(root,'mock-login'),doc=join(root,'mock-document'),alias=join(base,'alias')
    const skill=join(profile,'skills','SKILL.md'),allowed=join(base,'mock-public')
    mkdirSync(join(profile,'skills'),{recursive:true})
    for(const path of [login,doc,skill,allowed]) writeFileSync(path,'synthetic')
    symlinkSync(doc,alias)
    for (const account of [undefined,login]) {
      const policy=publicSandbox({base,profile,bin},account)
      const read=path=>spawnSync('/usr/bin/sandbox-exec',['-p',policy,bin,path],{cwd:base,encoding:'utf8'})
      assert.equal(read(allowed).stdout,'synthetic')
      assert.equal(read(login).status===0,!!account)
      for(const path of [doc,alias,skill]) {
        const r=read(path)
        assert.notEqual(r.status,0)
        assert.equal(r.stdout,'')
      }
    }
  })

