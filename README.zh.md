# dsh-workspace-balance（工作区余额）

[English](README.md) | 中文

一个 DeepSeek Harness（DSH）插件，在每个会话窗口标题栏的右侧显示两个数字：

- **余额**：当前登录的 DeepSeek 账户钱包总余额（充值 + 赠送），通过 Host 的 `deepseekAccount` 服务读取。
- **本区**：当前工作区（会话 header 里 `cwd` 对应的目录）的累计消费，按会话日志里的 token 用量与公开价目表在本地以人民币估算。

标题栏里是一枚紧凑的胶囊（`余额 ¥12.34 | 本区 ¥0.56`）。悬停查看明细（充值/赠送钱包、请求数、Token 数、会话数、更新时间），点击刷新。每 30 秒轮询一次，页面重新可见时也会刷新。

## 安装

1. 在 DSH 里打开 **插件**，选 **添加插件**，然后选择本目录（或以链接方式装进 profile）。
2. 启用 **工作区余额** 这一行，打开一个新会话，胶囊会出现在标题栏现有工具区旁边。

要求：DSH `^0.3.0-rc.2`。余额需要登录 DeepSeek 账户（`deepseek-account` provider）。账户服务不存在或未登录时，余额显示 `—` / `未登录`，本区消费仍照常工作。

## 本区消费怎么算

- 用量来自持久化的会话事件（`assistant/message` 与 `compaction/summary`）。首次打开某个工作区时，会通过 `sessionQuery.readSession()` 对每个会话做一次历史回填，跳过 fork 继承来的历史。header 的 `cwd` 属于该工作区的子代理会话也会计入。
- `<repo>/.dsh/gitworktree/<branch>` 下的 worktree 会折叠回 `<repo>`，因此 worktree 会话计入其仓库工作区。
- 费用 = 输入、输出、缓存读、缓存写四种 token 按价目表每百万人民币费率计费，并应用价目表里的时间规则、上下文分档、每日高峰/低谷时段与日历（见 `lib/pricing.js`）。
- 价目表默认使用 DSH token-usage 生态里的公开镜像（`gitee.com/oyw125/model-price-table`、`LaoYueHanNi/model-price-table`），缓存 24 小时于数据目录；如果本机已有 `token-usage/pricing.ccsa.json` 会优先复用。有缓存时不需要联网。
- 价目表里没有的模型仍然统计 token，但不计入金额：此时胶囊金额后带 `+`，悬停说明里标出未计价记录条数；完全没有价目表时胶囊显示 Token 总数（`1.2M tok`）。

## 数据与隐私

全部数据保存在 `$DSH_HOME/workspace-balance/`：

| 文件 | 内容 |
| --- | --- |
| `usage.jsonl` | 去重后的逐请求用量记录：会话 id、cwd、时间、模型、provider、四种 token 数。 |
| `state.json` | 已折叠的会话 cwd 与已完成历史回填的会话集合。 |
| `pricing.json` | 最近一次获取的公开价目表。 |

用量和提示词内容都不会离开本机。对外请求只有公开价目表拉取（缓存缺失或超过 24 小时时）以及 Host 自己的 DeepSeek 余额查询。关闭插件后标题栏胶囊消失；已存文件保留，直到手动删除。

## 已知限制

- 余额只覆盖当前登录的 DeepSeek 账户，其他 provider 不查询。
- 消费是本地估算，不等于平台最终账单；缓存价、高峰时段、未知别名都取决于公开价目表。
- 历史完整度取决于会话日志保留的内容；磁盘上已被删除的会话无法重建。实时记录从插件启用时开始。
- 标题栏胶囊是单行组件，不打开独立面板；明细都在悬停提示里。

## 开发

```sh
node --test tests/
```

测试覆盖用量归一化与事件记录、cwd/worktree 折叠、计价解析（高峰时段、日历、上下文规则），以及用 React 替身验证 Client HUD 的注册与渲染路径。

## 许可

MIT。计价解析器是独立精简实现，规则集合对应公开 DSH token-usage 生态的价目表语义。
