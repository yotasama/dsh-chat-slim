# dsh-chat-slim

[English](README.md)

一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 Host 插件，用来让较长的 Web 聊天历史传输更小、阅读更清爽。

> **范围说明：** `dsh-chat-slim` 只裁剪发给 Web 客户端的内容。它**不会**压缩模型上下文、降低 token 用量、改变工具执行，也不会改写磁盘上的 Session 日志。它是上下文压缩类插件的补充，不是替代品。

## 它会改动什么

- 将至少两个连续成功的工具调用及其结果折叠成一条合成的 `Tool call summary` 工具调用/结果。摘要包含调用次数、步数和出现最多的工具；单个成功调用保持展开。
- 缩短工具参数和工具结果：默认成功输出最多保留 300 字符，失败输出最多保留 1,024 字符，错误信息会保留。
- 每个历史窗口只保留每种请求头的一份；请求头保留调用配置和工具名，省略工具描述和输入参数定义（schema）。
- 折叠注入的上下文（包括 `runtime-context`、`time-context`、`skill-catalog`）：历史页中移除或替换为省略标记，实时帧中替换为省略标记。
- 将思考内容压缩为 80 字符预览；快照只保留最近一条助手思考，历史翻页完全省略思考。
- 真实用户文本默认只有超过 50,000 字符时才会被截断。
- 用带 `ignorable: true` 的惰性 `x` 事件填补被合并或删除的序号位置，因为浏览器端的 journal 要求序号连续。

完整的原始数据仍保存在磁盘上的 Session 日志中。

## 安装

```sh
dsh plugin --profile web add dsh-chat-slim
```

在 Web 界面中打开**插件** → **添加插件**，输入 `dsh-chat-slim`，安装后在完成对话框中选择**立即启用**。如果直接关闭对话框，插件会保持已安装但关闭，之后可在**插件**页再启用**聊天历史瘦身**。

在 npm 发布之前或不想通过 npm 安装时，可以直接从 GitHub 安装：

```sh
dsh plugin --profile web add github:yotasama/dsh-chat-slim
```

没有构建脚本；唯一的 peer 依赖 `@deepseek-ai/schemastery` 由 DSH 提供。测试刚发布的版本时建议固定版本号（例如 `dsh-chat-slim@0.1.0`），因为 pnpm 在不固定版本时可能解析到至少发布满 24 小时的最新版本。

## 验证

1. 打开**插件**页，确认 **聊天历史瘦身** 已经安装并启用，显示聊天气泡图标，详情页里有预览图。
2. 打开一个较长会话并重新加载。至少两个连续成功工具调用应合并成一条 **Tool call summary**；单个成功调用保持展开，其较长的工具输出里应出现类似 `…[omitted 120 chars]` 的标记。
3. 在**插件**页停用**聊天历史瘦身**，重新打开该会话。原始完整历史应恢复，因为日志本身没有被修改；如果当前会话仍显示裁剪后的条目，请刷新页面。

## 配置

插件使用默认值即可工作。它没有应用内设置表单。要修改默认值，请在当前 profile 的 `cordis.patch.yml` 中添加按 id 匹配的覆盖项；在本机回环浏览器上，设置页头里的**打开配置文件**会打开这个文件。

```yaml
- id: dsh-chat-slim
  config:
    language: zh
    maxToolResultChars: 500
```

匹配到的 patch 会整体替换该行的 `config`；省略的字段使用下面的默认值。

| 字段 | 默认值 | 允许值 | 含义 |
|---|---|---|---|
| `language` | `en` | `en`、`zh` | 合成摘要和省略标记使用的语言。 |
| `maxToolResultChars` | `300` | 1–1,000,000 | 成功工具输出的字符上限。 |
| `maxFailedToolResultChars` | `1024` | 1–1,000,000 | 失败工具输出的字符上限。 |
| `maxReasoningPreviewChars` | `80` | 1–10,000 | 实时帧和 follow 快照中的思考预览上限；历史翻页始终省略思考。 |
| `maxUserTextChars` | `50000` | 1–10,000,000 | 真实用户文本的字符上限。 |

超出允许值的配置会让插件行无法激活。

## 停用与卸载

在**插件**页停用**聊天历史瘦身**即可停止裁剪，停用本身不需要额外配置。

```sh
# 从 profile 中移除插件
dsh plugin --profile web remove dsh-chat-slim
```

## 兼容性与限制

- **DSH 版本：** 需要 `^0.3.0-rc.2`；已在 DSH 0.3.0-rc.2 上验证。Node 版本使用对应 DSH 的要求（当前为 `^24.22.3 || >=26.13.1`）。
- **实现方式：** 这是 Host 侧插件，会包装 `sessionController.follow`、`page` 和 `events`。`page` 已被标记为弃用，替代者是 `events`；两者都已包装，因此当前和未来的客户端都能覆盖。这些依赖内部方法的形状，DSH 升级后可能需要同步更新插件。`^0.3.0-rc.2` 接受 0.3.x 中低于 `0.4.0` 的版本。
- **影响其他客户端：** 裁剪发生在 session controller 层，因此凡是使用这些方法的客户端都会看到裁剪后的内容，不只是官方 Web 聊天界面。
- **标签：** 生成的摘要和省略标记跟随 `language` 配置（默认 `en`，可选 `zh`）。
- **和其他插件共存：** 不建议再叠加其他同样改写会话历史的插件。多层包装可能对同一窗口重复裁剪，或在 surface 记录上互相干扰。
- **不适合 API 消费方：** 合成的工具摘要和惰性 `x` 记录只存在于传输层。需要精确历史工具输出的代码应直接读取 Session 日志，或在停用本插件后运行。
- **不保证性能提升：** 该插件原则上能减少负载和渲染工作，但仓库没有附带基准测试，实际收益取决于会话和工具输出。
- **与 DeepSeek 官方无关。** 这是一个社区插件。

裁剪后的视图不显示原始工具输出。需要查看原始内容时，请停用插件并重新打开会话；如果当前会话仍显示裁剪后的条目，请刷新页面。也可以不停用插件，直接通过 Session Header 的更多操作菜单选择**复制会话为 Markdown** 或**下载 Session 日志**，或使用 `/export` 读取完整的持久历史。

## 开发

使用 DSH 支持的 Node 版本即可；唯一的 peer 依赖 `@deepseek-ai/schemastery` 由 DSH 提供，同时作为 devDependency 供测试直接导入插件。

```sh
npm install       # 获取直接测试用的 devDependency
npm test          # 裁剪规则和 controller 包装的单元测试
node --check index.js
node --check transform.js
```

测试只使用 Node 内置的 test runner，覆盖纯函数形式的裁剪辅助函数，以及 `follow`、`page`、`events` 的包装生命周期，包括清理和失败回退。

```text
index.js          插件入口：Config、生命周期和 sessionController 包装
transform.js      可配置的传输内容裁剪辅助
locale/           Plugin Manager 的标题和描述（en、zh）
docs/             详情页与预览图
test/             单元测试和事件夹具
cordis.patch.yml  插入 Host 插件行的 bundle patch
```

## 许可证

MIT
