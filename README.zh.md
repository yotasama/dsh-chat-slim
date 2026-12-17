# dsh-chat-slim

[English](README.md)

一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 Host 插件，用来让较长的 Web 聊天历史传输更小、阅读更清爽。

> **范围说明：** `dsh-chat-slim` 只裁剪发给 Web 客户端的内容。它**不会**压缩模型上下文、降低 token 用量、改变工具执行，也不会改写磁盘上的 Session 日志。它是上下文压缩类插件的补充，不是替代品。

## 它会改动什么

- 将连续成功的一组（两个或更多）工具调用及其结果折叠成一条合成的 `Tool call summary` 工具调用/结果。摘要包含调用次数、步数和出现最多的工具。
- 缩短工具参数和工具结果：成功输出最多保留 300 字符，失败输出最多保留 1,024 字符，错误信息会保留。
- 每个历史窗口只保留每种请求头的一份，并移除请求头里的工具描述。
- 折叠注入的上下文（包括 `runtime-context`、`time-context`、`skill-catalog`），并去掉重复的初始化信息。
- 将思考内容压缩为 80 字符预览；快照只保留最近一条助手思考，历史翻页完全省略思考。
- 真实用户文本只有超过 50,000 字符时才会被截断。
- 用带 `ignorable: true` 的惰性 `x` 事件填补被合并或删除的序号位置，因为浏览器端的 journal 要求序号连续。

完整的原始数据仍保存在磁盘上的 Session 日志中。

## 安装

```sh
dsh plugin --profile web add dsh-chat-slim
```

在 npm 发布之前或不想通过 npm 安装时，可以直接从 GitHub 安装：

```sh
dsh plugin --profile web add github:yotasama/dsh-chat-slim
```

没有运行时依赖，也没有构建脚本。测试刚发布的版本时建议固定版本号（例如 `dsh-chat-slim@0.1.0`），因为 pnpm 在不固定版本时可能解析到至少发布满 24 小时的最新版本。

## 验证

1. 打开**插件**页，确认 **聊天历史瘦身** 已经安装，显示聊天气泡图标，详情页里有预览图。
2. 打开一个较长会话并重新加载。连续两个以上成功工具调用应合并成一条 **Tool call summary**；较长的工具输出里应出现类似 `…[omitted 120 chars]` 的标记。
3. 在**插件**页停用**聊天历史瘦身**，重新打开该会话。原始完整历史应恢复，因为日志本身没有被修改。

## 停用与卸载

在**插件**页停用**聊天历史瘦身**即可停止裁剪，不需要配置页或额外设置。

```sh
# 从 profile 中移除插件
dsh plugin --profile web remove dsh-chat-slim
```

## 兼容性与限制

- **DSH 版本：** 需要 `^0.3.0-rc.2`；已在 DSH 0.3.0-rc.2 上验证。Node 版本使用对应 DSH 的要求（当前为 `^24.22.3 || >=26.13.1`）。
- **实现方式：** 这是 Host 侧插件，会包装 `sessionController.follow`、`page` 和 `events`。`page` 已被标记为弃用，替代者是 `events`；两者都已包装，因此当前和未来的客户端都能覆盖。这些依赖内部方法的形状，DSH 升级后可能需要同步更新插件。版本范围刻意做了上限。
- **影响其他客户端：** 裁剪发生在 session controller 层，因此凡是使用这些方法的客户端都会看到裁剪后的内容，不只是官方 Web 聊天界面。
- **界面文案：** 生成的摘要和省略标记目前是英文。
- **和其他插件共存：** 不建议再叠加其他同样改写会话历史的插件。多层包装可能对同一窗口重复裁剪，或在 surface 记录上互相干扰。
- **不适合 API 消费方：** 合成的工具摘要和惰性 `x` 记录只存在于传输层。需要精确历史工具输出的代码应直接读取 Session 日志，或在停用本插件后运行。
- **不保证性能提升：** 该插件原则上能减少负载和渲染工作，但仓库没有附带基准测试，实际收益取决于会话和工具输出。
- **与 DeepSeek 官方无关。** 这是一个社区插件。

裁剪后的视图不显示原始工具输出。需要查看原始内容时，请停用插件并重新打开会话，或使用 DSH 工具检查/导出 Session 日志。

## 开发

使用 DSH 支持的 Node 版本即可，没有运行时依赖。

```sh
npm test          # 裁剪规则和 controller 包装的单元测试
node --check index.js
node --check transform.js
```

测试只使用 Node 内置的 test runner，覆盖纯函数形式的裁剪辅助函数，以及 `follow`、`page`、`events` 的包装生命周期，包括清理和失败回退。

```text
index.js          插件入口：包装 sessionController.follow/page/events
transform.js      纯函数形式的传输内容裁剪辅助
locale/           Plugin Manager 的标题和描述（en、zh）
docs/             详情页与预览图
test/             单元测试和事件夹具
cordis.patch.yml  插入 Host 插件行的 bundle patch
```

## 许可证

MIT
