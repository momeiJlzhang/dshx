import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { launch } from './sdk-profile.mjs'
import { clean } from './text.mjs'

// The offline test SDK has no permission prompts. Any unexpected SDK request is
// rejected before notifying the caller, including while it is shutting down.
export class Runtime {
  pending = new Map()
  sequence = 0
  diagnostic = ''
  closed = false
  constructor(spec, notify) {
    this.notify = notify
    const { node, args, env } = launch(spec)
    const child = this.child = spawn(node, args, { env, cwd: spec.cwd, stdio: 'pipe' })
    this.exited = new Promise(resolve => child.once('close', (code, signal) => {
      this.closed = true
      this.fail(new Error('dsh 已退出 (' + (signal || code) + ') ' + clean(this.diagnostic).slice(-650)))
      resolve(code)
    }))
    child.on('error', error => this.fail(error))
    child.stdin.on('error', error => this.fail(error))
    child.stderr.setEncoding('utf8').on('data', s => { this.diagnostic = (this.diagnostic + s).slice(-1500) })
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', error => this.fail(error))
    lines.on('line', line => {
      try { this.dispatch(JSON.parse(line)) }
      catch (error) { this.fail(new Error('dsh 事件读取失败 ' + clean(error.message))) }
    })
  }

  fail(error) {
    this.failure ??= error
    for (const { reject } of this.pending.values()) reject(error)
    this.pending.clear()
  }

  write(payload) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')
  }

  request(method,params) {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.sequence
    return new Promise((resolve,reject)=>{
      this.pending.set(id,{resolve,reject})
      this.write({id,method,params})
    })
  }

  dispatch({id,method,params,error,result}) {
    if(method) {
      if(id!=null){
        if(method==='approval/request') this.write({id,result:{outcome:'rejected'}})
        else if(method==='user-question/ask') this.write({id,result:{cancelled:true}})
        else this.write({id,error:{code:-32601,message:'Unsupported request'}})
      }
      this.notify(method,params)
      return
    }
    const pending = this.pending.get(id)
    this.pending.delete(id)
    if (error) pending?.reject(new Error(clean(error.message)))
    else pending?.resolve(result)
  }

  async close(abort = false) {
    if (this.closed) return
    if (abort || this.failure) {
      this.child.kill('SIGTERM')
    } else {
      this.request('shutdown').catch(() => {})
    }
    const code = await Promise.race([this.exited, sleep(4000, 'timeout', { ref: false })])
    if (code === 'timeout') {
      this.child.kill('SIGKILL')
      await this.exited
    }
    if (!abort && code !== 0) throw new Error('dsh 退出异常，会话可能未完全保存。')
  }
}
