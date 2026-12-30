import { existsSync, readFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Locate the installed YAML parser used for reversible desktop configuration.
const root = fileURLToPath(new URL('..', import.meta.url))
const version = '0.2.2-rc.5'

export function installation() {
  for (const folder of [process.env.DSHX_RUNTIME, join(root, 'node_modules/@deepseek-ai/dsh'),
    '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh', '/usr/local/lib/node_modules/@deepseek-ai/dsh',
    resolve(dirname(process.execPath), '../lib/node_modules/@deepseek-ai/dsh')].filter(Boolean)) {
    const manifest = join(folder, 'package.json')
    if (!existsSync(manifest)) continue
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    if (pkg.name === '@deepseek-ai/dsh' && pkg.version === version) {
      const node = process.env.DSHX_NODE || [resolve(folder, '../../../../bin/node'),
        '/opt/homebrew/bin/node', process.execPath].find(existsSync)
      return { version, node, bin: resolve(folder, 'lib/bin.js') }
    }
  }
  throw new Error('需要 @deepseek-ai/dsh@' + version + ' 和 Node 24.9+。请指定 DSHX_RUNTIME 或在 dshx 项目安装这个版本。')
}
