#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { checkDesktopVersion,dailyInstall } from '../src/daily-install.mjs'

try {
  const [action='status',...args]=process.argv.slice(2)
  if (args.length) throw Error('用法 node scripts/daily.mjs [status|install|remove]')
  if (action==='install') {
    const version=execFileSync('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw',
      '/Applications/DeepSeek Harness.app/Contents/Info.plist'],{encoding:'utf8'}).trim()
    checkDesktopVersion(version)
  }
  console.log(JSON.stringify(dailyInstall(action),null,2))
} catch (error) {
  console.error(error.message)
  process.exitCode=1
}
