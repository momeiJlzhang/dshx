#!/bin/zsh -f
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if ! /usr/bin/shasum -a 256 -c -s SHA256SUMS; then
  print -u2 -- '文件校验失败。请重新解压完整的 DSHX 插件包。'
  exit 1
fi
node scripts/daily.mjs remove
print -r -- 'DSHX 调度已从当前用户的 DSH 配置移除。重新打开 DSH 生效。'
print -r -- '未删除本地备份、插件快照和个人预设。'
