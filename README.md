# DSHX 智能调度

DSHX 是 DeepSeek Harness（DSH）的 macOS 桌面插件。在标准会话的发送框里，可以给理解、决策、执行和验收分配不同的模型与思考深度。第一次使用时，四个角色都可以跟随发送框。

[图文使用手册](docs/user-guide.md) · [离线安装说明](installer/README.txt) · [调度流程](plugin/role-controls/daily.mjs)

| 点击开关启用调度 | 点击右侧箭头设置分工 |
| --- | --- |
| ![发送框中的调度开关](docs/images/sender-off.jpg) | ![开启后的调度开关和下拉箭头](docs/images/sender-on.jpg) |

图中是早期版本的界面，当前开关显示「调度外部模型」。开启调度无需更改 DSH 的工具权限。

## 从源码安装

当前源码版本为 `0.1.29-local.17`。安装器只接受 DeepSeek Harness 桌面版 `0.3.0-rc.2` 和 `0.3.0-rc.3`。运行插件还需要 Node.js 24.9 及以上和 `@deepseek-ai/dsh@0.2.2-rc.5`。桌面应用和 npm 运行时各有自己的版本号。

1. 将 DeepSeek Harness 放入「应用程序」，完成首次启动和登录。按[安装说明](installer/README.txt)核对环境。
2. 保存工作，按 ⌘Q 完全退出 DSH。在项目根目录执行以下命令。

   ```sh
   node scripts/daily.mjs status
   node scripts/daily.mjs install
   ```

3. 重新打开 DSH，在「设置 → 插件 → DSHX 智能调度」确认插件已启用。新建标准会话，在发送框打开「调度外部模型」。
4. 点击开关右侧的箭头，设置分工后点「保存并记住」。下一轮开始使用新设置。

安装器修改当前用户的 `~/.dsh/profiles/desktop/cordis.patch.yml`，将备份和插件快照保存在 `~/.dsh/dshx-daily/`。移除前先退出 DSH，再运行 `node scripts/daily.mjs remove`。安装器会保留预设、快照和配置备份。请将这些文件留在本机。

## 一轮调度如何工作

| 阶段 | 默认行为 |
| --- | --- |
| 理解 | DSH 在当前权限内只读检索，整理问题和可用材料。 |
| 决策 | 比较方案并给出步骤。默认等待决策请求结束再执行，决策失败时仍可能继续执行。 |
| 执行 | DSH 根据原始任务和会话权限操作文件、调用工具并验证结果。 |
| 验收 | 交付后在后台核对结果片段和本地检查摘要。在「调用记录」里查看结论、引用和局限。 |

四个角色都能选择 DSH 内置模型、Codex CLI 或 agy。外部模型提供建议，实际工具调用由 DSH 完成。选择外部执行模型时，发送框需要选用能处理原始资料的 DSH 模型。

**使用外部来源前，请确认相关资料可以发送。** 调度会自动发起模型请求，可能产生费用。决策与验收可收到筛选后的连续代码或文档片段。验收还可收到结果片段和本地检查摘要。过滤规则无法保证清除所有敏感信息。请在[使用手册](docs/user-guide.md)中核对数据范围。

## 测试与打包

在项目根目录运行。测试安装器和 SDK 需要上述本机运行时。

| 命令 | 用途 |
| --- | --- |
| `node --test test/review.test.mjs` | 验证本版的调度顺序、材料筛选、结果验收与取消逻辑 |
| `npm test` | 运行仓库中的测试，包括桌面插件、模型选择、隔离、安装和打包 |
| `npm run status` | 检查当前配置。状态为 `older` 表示快照与源码不同 |
| `npm run pack:local` | 在「交付」目录生成离线 ZIP 和 SHA-256 校验文件，不自动安装或覆盖同名包 |

打包和安装共用 [运行文件清单](src/daily-install.mjs)。调整运行依赖时请同步更新清单，并保持根目录与[插件清单](plugin/role-controls/package.json)的版本一致。
