import { listAgy } from './agy.mjs'
import { listCodex } from './codex-cli.mjs'
import { createCatalog } from './model-catalog.mjs'

const providers={'codex-cli':listCodex,agy:listAgy}
export async function discoverCatalog(loaders=providers,timeout=18000,sources={}) {
  const statuses={}
  const found=await Promise.all(Object.keys(providers).map(async source=>{
    if(sources[source]===false){statuses[source]={count:0,disabled:true};return []}
    const signal=AbortSignal.timeout(timeout)
    try {
      const rows=await loaders[source](signal)
      signal.throwIfAborted()
      if(!rows.length||rows.some(row=>row.source!==source))throw Error('无可用模型')
      createCatalog(rows)
      statuses[source]={count:rows.length}
      return rows
    }catch{
      statuses[source]={count:0,error:signal.aborted?'读取超时':'读取失败，请检查安装和登录'}
      return []
    }
  }))
  return createCatalog(found.flat(),statuses)
}
