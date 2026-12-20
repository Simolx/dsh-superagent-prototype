# 009 使用说明（中文）

本文是 dsh-superagent 的现场手册：它怎么工作、在哪里看、怎么发起请求、日常怎么运维，以及以后接其他平台要做什么。设计细节按顺序读 [000 理念](000-philosophy.md) 到 [008 扩展手册](008-cookbook.md)；本文不重复它们，只把运营者每天会用到的东西放在一起。

## 一句话与心智模型

dsh-superagent 是一个“主动型”编码 agent：它监听一个 GitHub 仓库（可选再加飞书），把**被授权的人**提出的请求变成一个 **Ticket**，在独立的 DSH Session 和独立目录里执行，最后回到原来的对话里回复，例如给出一个 PR。它只做被请求的事，或团队写下的规则允许它做的事；它只在有人必须行动、或有结果可用时说话。

```mermaid
flowchart LR
  S[Source] -->|Trigger| T[Thread]
  T -->|批量| E[Eval]
  E -->|accept / stop / ignore| K[Ticket]
  K -->|Assignment| W[Executor]
  K -->|Channel| S
```

| 概念 | 一句话 |
| --- | --- |
| Source | 事件来源：一个 GitHub 仓库，或一个飞书 bot 所在的群/私聊 |
| Trigger | 一条不可变的事件，例如一条 @ 了 agent 的评论 |
| Thread | 同一话题下按时间排列的 Trigger；Eval 在 Thread 内串行 |
| Eval | 判断这条消息是否在请求新工作，以及授权强度（明确/推断） |
| Ticket | 一次被授权的工作；有独立的生命周期和 Mandate |
| Executor | 执行 Ticket 的 DSH Session + 目录；每个 Ticket 一个 |
| Channel | 回复写回来源的通道，例如 GitHub 评论或飞书话题回复 |

## 示例配置

> 下表是通用占位示例；其他主机（WSL/Linux/Windows→WSL）按 `docs/010-setup-portable-zh.md` 替换成自己的部署值。009 其余章节讲的是通用行为，不依赖具体环境。

| 项 | 值 |
| --- | --- |
| DSH profile | `superagent`（与日常使用的其他 profile 分开） |
| 面板 | `http://127.0.0.1:<PORT>`，侧栏 **Superagent** |
| stateDir | `<HOME>/.dsh/state/superagent` |
| agent GitHub 账号 | `<AGENT_GITHUB_LOGIN>` |
| 监听的仓库 | `<OWNER>/<REPO>` |
| GitHub CLI | `<REPO_DIR>/.local/bin/gh-agent`（只登录 agent 账号） |
| 飞书 bot CLI | `<REPO_DIR>/.local/bin/lark-bot`（只允许 bot 身份） |
| 本地 clone | `<CLONE_DIR>` |
| 分支前缀 | `agent/` |
| 接受模式 | `observe`（推断型工作只记录，不执行） |
| auto-merge | 否；由人合并 PR |
| 模型 | 默认继承已配置的 `desktop`/`web` profile 模型；两者都未配置时不添加模型 |
| 服务运行时 | 已安装的 `dsh`（满足 `engines.dsh`） |

> 服务直接在项目 checkout 内运行 `scripts/dsh-superagent start|status|restart|stop`，不需要全局命令或用户级包装脚本，也不读取 Claude Code 或其他 agent 的配置。模型 key 由 DSH 凭据存储 `~/.dsh/.credentials.yaml` 解析；tmux 服务在独立会话 `dsh-superagent` 中运行。

> 飞书是可选配置：完成 [006 部署](006-deployment.md) 的 Feishu bot 步骤后，在面板 **Settings → Sources → 飞书** 保存 `.local/bin/lark-bot`，服务才会从 `paused` 变为可用。

## 发起工作

### GitHub

从允许名单里的账号（`<ALLOWED_LOGIN>`）在仓库里：

- 新建一个 Issue，正文里写 `@<AGENT_GITHUB_LOGIN> <请求>`；或
- 在已有 Issue/PR 下发一条新评论，写 `@<AGENT_GITHUB_LOGIN> <请求>`。

agent 会在一个轮询周期（默认 60 秒）内看到通知，创建 Ticket，先回一条确认，然后在自己的 Session/目录里工作。结果回到原 Issue/评论，通常是 PR 链接或一句话结论。

不会触发的情况：

- 通过**编辑旧 Issue 正文**加上的 mention（GitHub 不会为此发通知）；
- 不在允许名单里的人；
- Source 关闭，或 **Pause processing** 打开；
- 机器人账号的评论，除非它在 Source 的 bot 名单里，且内容 @ 了 agent 或落在“接收全部消息”的范围。

### 飞书

在配置过的群里 `@bot <请求>`，或直接私聊 bot（如果开启了私聊）。bot 必须在群里；名单可以固定维护，也可以从某个群同步（本项目当前用固定名单，面板可改）。飞书消息的回复留在原话题。

### 谁能发起

授权来自 **Policy → On each Source** 的 allowed 名单，按 Source 各自的身份记录，不跨平台映射。名单为空时，任何请求都不会变成 Ticket。`observe` 模式下，推断型候选会被评估并记录为“would accept”，但不会执行；确认行为稳定后再考虑 `auto`。规则和准入表见 [002 授权](002-authorization.md)。

## 面板怎么读

打开面板先回答三个问题：现在有没有需要我处理的？系统是否健康、在做对的事？某件事从 Trigger 到 Ticket 的经过是什么？

| 页面 | 回答什么 |
| --- | --- |
| Overview | 需要人处理的 Ticket、系统问题、最近 24 小时的活动和 Executor 负载 |
| Source | 每个 Source 的状态、setup 问题、过滤/丢弃的消息及原因 |
| Trigger | 按已订阅、评估中、24 小时新 Trigger、全部 Thread 查看时间线 |
| Eval | 每次判断的结果、理由和命中的规则 |
| Execution | Executor 状态、暂停处理、按阶段筛选 Ticket；Ticket 详情含授权、输入、订阅和 Assignment |
| Settings | Sources、Eval、Execution、Prompts、Deployment 五组设置及保存历史 |

Ticket 的阶段按“最先匹配”的顺序读：

| 阶段 | 含义 |
| --- | --- |
| Input undelivered | 输入没能送进 Executor，正在重试 |
| Awaiting answer | Executor 提了一个需要人回答的问题 |
| Awaiting review | 最新 Report 是 `ready`，等你看结果 |
| Blocked / Failed | 卡住或失败，需要人或修复后重试 |
| Queued | 还没有 Assignment，或 Assignment 在等待 |
| Waiting for a Trigger | 这一轮做完了，等 Thread 上的新消息 |
| Working | 其余情况 |

## 日常操作

- **暂停处理**：Execution → **Pause processing**。暂停后 Sources 仍记录 Trigger，正在跑的 Executor 回合不被打断；恢复后继续。
- **重试**：Ticket 处于 Input undelivered、Blocked、Failed 时，Ticket 详情里可 **Retry**；会在同一 Session、目录、分支和 PR 上重新开始。
- **停止**：Ticket 详情里 **Stop**，会撤回 Mandate；之后同一 Thread 的新工作要重新经过 Eval。
- **催状态**：对等待中的 Ticket 请求 status；它会用闲聊以外的下一次机会回答。
- **给上下文**：主 Session 可以给 Ticket 加一条 note（只给事实，不给授权）。
- **重新评估**：对没有有效判断的 Trigger，面板提供 **Evaluate again**；被 Executor 接管的后续消息也可以用同样方式送回 Eval。
- **退订**：Thread 上可以退掉所有 Subscription；Ticket 不再跟这个 Thread。
- **改名单**：Settings → Eval → On each Source，直接编辑 allowed 行并保存；保存后 Policy 版本变化，受影响的 live Ticket 会收到通知。

## 团队规则

三组团队文本在 **Settings → Prompts**：

| 组 | 写什么 |
| --- | --- |
| Communication | 什么时候发消息、消息多长、GitHub 披露行、怎么处理 review、哪些普通账号算 review bot |
| Ticket scope | Ticket 做到哪一步、什么时候停下来交草稿 |
| Delivery requirements | PR 里要什么证据、auto-merge 条件、commit 作者 |

本机默认：

- GitHub 每条消息以 `This is by an automated agent, not a human` 开头；
- 没有配置 merge CLI，所以 **人合并每个 PR**；
- commit 作者是 agent 账号（`<AGENT_GITHUB_LOGIN>` 的 noreply 地址）。

Prompt 改的是“模型被告知什么”，不改变工具权限、准入规则或 Mandate；详见 [004 提示词](004-prompts.md)。

## 运维

```sh
cd <REPO_DIR>
scripts/dsh-superagent start
scripts/dsh-superagent status
scripts/dsh-superagent restart
scripts/dsh-superagent stop
```

`status`、`start`、`restart` 的退出码：

| 码 | 含义 |
| --- | --- |
| 0 | 正常运行 |
| 1 | 没运行、跑了两个、不回答，或 runtime 报错；重启可能修复 |
| 2 | 在运行，但某个部件（Source、Policy sync 等）报错；重启不修 |
| 3 | 在运行，但等待 setup；重启不修 |

日志在仓库的 `.artifacts/dsh-superagent-superagent-<日期>-<时间>-<pid>.log`，保留最近 20 个。控制文件在 `.artifacts/control/profiles/superagent/`。

**每小时检查**：在 `desktop` profile 里建一个每小时任务，调用 `<REPO_DIR>/scripts/dsh-superagent --profile superagent status`，按 [006 部署](006-deployment.md) 的 Hourly check 处理退出码；重启用 `--respect-stop restart`，这样手动 `stop` 不会被自动拉起。

**升级**：

1. 等没有 Executor 正在跑；
2. 备份 `<stateDir>/orchestrator.sqlite`；
3. `git pull && pnpm install && pnpm build`；
4. `scripts/dsh-superagent restart`，看 `status`。

数据库被新版本迁移后不能回退；回滚需要升级前的备份。升级 DSH 或原型后，重点看 `worker` 健康和 `status` 是否仍为 0。

## 安全边界

- 两个预设（`dsh-superagent-worker`、`dsh-superagent-router`）以**操作员的 OS 用户**、`danger-full-access` 运行；CLI wrapper 只是选凭据，不是隔离边界。需要隔离时，给 agent 单独的 OS 账号。
- 个人 CLI（例如登录了你本人账号的 `gh`）应写进 Execution → `blockedCommands`，避免 worker 误用。worker 的 shim 已经把 `gh` / `lark-cli` 指向 agent/bot 凭据，所以不要列这两个名字本身；要列的是其他个人 CLI。
- 不要把 App Secret、API Key、token 写进 prompt、仓库或 Ticket 备注。模型凭据放在 DSH 凭据存储 `~/.dsh/.credentials.yaml` 或操作员进程环境中；飞书 secret 只在 `lark-cli config init` 的 stdin 里出现。
- agent 以 `<AGENT_GITHUB_LOGIN>` 的名字评论、开 PR、发消息；运营者要读它在团队面前说的话，并在 Prompt 里纠正错误。详见 [000 理念](000-philosophy.md) 的 Responsibility。

## 能接什么、怎么扩

| 平台 | 状态 |
| --- | --- |
| GitHub | ✅ 已实现（通知、Issue/PR 讨论、CI、PR 合并/关闭） |
| GitCode | ✅ 已实现（通知、Issue/MR 讨论、CI、MR 合并/关闭） |
| 飞书 / Lark | ✅ 已实现（群、私聊、话题、图片、成员同步） |
| GitLab | ❌ 未实现；需要新增 Source kind |
| 其他 IM（Slack、钉钉、企业微信等） | ❌ 未实现；需要新增 Source kind |

**新增 IM 或代码托管平台的接入点**（按 [008 扩展手册](008-cookbook.md) 的 Add a Source 做）：

1. 把平台事件映射成 Trigger、Thread、actor、Channel address 和接收范围（scope）；
2. 实现 `SourceKind` 的 `schema`、`fields`、`health`、`scope`、`channel`、`threadContext`、`policy`、`environment`；
3. 写插件入口和轮询/事件循环，处理 setup 未完成、Source 关闭、游标、健康、abort；
4. 在 `tsdown.config.ts` 加入口，在 `package.json` 加 export，在 bundle 的 `cordis.patch.yml` 里以 disabled 插入，在 profile 里启用；
5. 加 skill、`SETUP_FIELDS` 的账号校验、测试，并更新 [007 架构](007-architecture.md) 的模块/测试表。

**CLI wrapper 约定**（新增平台也照此）：

- 代码托管：`<REPO_DIR>/.local/bin/<host>-agent`，只含 agent 凭据，提供通知读取、Issue/MR/评论/CI 读取、评论、push、开/合 PR/MR、取 ref；
- IM：`<REPO_DIR>/.local/bin/<im>-bot`，导出独立配置目录，只允许 bot 身份，提供收事件、读会话/线程、读成员、发送/回复（幂等 key）、解析 id；
- 环境变量用 `DSH_SUPERAGENT_<KIND>_*` 前缀；仓库标识由 Source 自己的 schema 定义（GitHub 是 `owner/name`，GitLab 是 `namespace/project`），不要塞进核心。

注意：GitLab 等尚未实现的平台不能通过改 GitHub 卡片的字段接入。GitHub 的 PR 绑定、PR 结束通知、`github/` 资源、`SETUP_FIELDS` 和内置 skill 都有平台耦合，新增平台要逐项处理，清单在 [007 架构](007-architecture.md) 的 “Source-specific dependencies”。具体的能力/依赖矩阵、IM/代码托管示例契约见 `docs/010-setup-portable-zh.md` 第 12 节；本节是扩展路径，不是配置开关。

## 常见问题

| 现象 | 先检查 |
| --- | --- |
| @ 了 agent 但没反应 | 发起人是否在 allowed；Source 是否开启；processing 是否暂停；mention 是否在**新** Issue/评论里（编辑旧正文不会触发） |
| Ticket 失败在 prepare | 本地 clone 是否存在、ref 是否取到、worktree 路径是否可写；面板 Ticket 错误里有命令输出，修好 `executor.prepare` 后 Retry |
| 飞书没有反应 | bot 是否在群里；`lark-bot config strict-mode` 是否为 `bot`；Source 是否保存了正确的 `lark-bot`；`GET state` 的 `health.feishu.state` 是否为 `ready`（`feishuProblem` 为 null 不代表可用，`paused` 仍可能是未配置） |
| `status` 退出 2 | 某个部件报错，重启不修；`errors` 里看具体部件和 detail |
| `status` 退出 3 | setup 等待；`setup.problem` 指向要修的设置 |
| 模型一直重试 | 检查 DSH 凭据存储 `~/.dsh/.credentials.yaml` 中 `apiKeyEnv` 引用的值（或操作员进程环境），看日志和 `models` 健康 |
| 面板提示 “Failed to load plugins” | DSH 升级后重启；确认 `dsh --version` 满足 `engines.dsh` |
| 同一件事被做了两次 | 检查 Ticket 是否被不同人重复接受；Thread 上的 follow-up 会进入已有 Ticket，而不是新 Ticket |

更多故障处理见 [006 部署](006-deployment.md) 的 Troubleshooting。可移植到另一台主机的完整步骤见 `docs/010-setup-portable-zh.md` 的平台适配层与附录。
