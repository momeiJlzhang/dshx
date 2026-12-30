#!/bin/zsh -f
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
print -r -- 'DSHX 智能调度 · 安装到当前用户的 DeepSeek Harness'
if ! /usr/bin/shasum -a 256 -c -s SHA256SUMS; then
  print -u2 -- '文件校验失败。请重新解压完整的 DSHX 插件包。'
  exit 1
fi
if [[ ! -d '/Applications/DeepSeek Harness.app' || ! -f "$HOME/.dsh/profiles/desktop/cordis.patch.yml" ]]; then
  print -u2 -- '请将 DeepSeek Harness 安装到「应用程序」，启动并完成初始化，退出后再安装插件。'
  exit 1
fi
if ! command -v node >/dev/null; then
  print -u2 -- '未找到 Node.js。请按 README.txt 中的准备步骤配置 Node.js 和 DSH 运行时。'
  exit 1
fi
if ! node -e 'const [m,n]=process.versions.node.split(".").map(Number);process.exit(m>24 || (m===24 && n>=9) ? 0 : 1)'; then
  print -u2 -- '请使用 Node.js 24.9 或更高版本。请查看 README.txt。'
  exit 1
fi
if ! node scripts/daily.mjs install; then
  print -u2 -- '未确认安装成功。请根据上方错误和 README.txt 核对环境。'
  exit 1
fi
print -r -- '已安装。请重新打开 DSH，在标准会话发送框底部点击「⚡ 调度外部模型 OFF」启用。'
print -r -- '全局设置在「设置 → 插件 → DSHX 智能调度」。'
