# GitCode Source — 设计文档

日期：2026-12-10
状态：待确认
相关文档：`docs/001-domain.md`、`docs/007-architecture.md`、`docs/008-cookbook.md`

## 1. 意图

GitCode 与 GitHub 都是团队目前的主要协作平台，且同一个仓库不会同时出现在两个入口。dsh-superagent 目前只有 GitHub Source；本设计新增一个与之平级的 **GitCode Source**，让托管在 GitCode 上的仓库获得同样的能力：监听发给智能体的请求、按 Policy 评估、开单、在执行器里完成工作、回到原 Issue / PR 讨论回复。

使用方式是现有的 DSH bundle，不引入第二套服务；GitCode 通过官方 CLI `gitcode` 访问，正如 GitHub 通过 `gh`。

## 2. 目标

- 一个可独立启用的 `gitcode` Source kind，配置目标仓库与智能体账号 CLI。
- **GitCode-only 部署**：没有 GitHub 账号或仓库时也能启动并正常工作；反之亦然。至少配置一个 Source。
- 通知（@ 提及等）成为 Trigger；仓库级 Issue、PR、评论、CI 可按开关接收。
- Issue / PR 讨论、行内评审评论 → Thread；回复写回同一讨论（含 discussion reply）。
- PR 跟随（分支名匹配）、合并 / 关闭通知、CI 失败与恢复。
- Policy 准入表、执行器环境变量、面板表单、prompt skill、setup 检查与 GitHub 对齐。
- 支持 **fork + MR** 工作流：智能体对上游只有读权限，改动推送到自己的 fork，再向上游开跨仓库 MR。
- GitHub Source 的行为与测试保持不变。

## 3. 非目标

- 不做 GitHub 与 GitCode 之间同一仓库的双入口、镜像或身份映射。
- 不迁移已有的 GitHub Trigger / Ticket 数据到 GitCode。
- 不新增 Webhook 形态的 Source；仍采用轮询，和现有 Source 一致。
- 不改变核心域模型（Source / Trigger / Thread / Ticket / Mandate / Assignment）。

## 4. 反目标

- 为了复用而重构 GitHub 的现有路径，导致 GitHub 行为或测试回归。
- 把 GitCode 的 API 细节放进 `src/core`。
- 无界地每轮扫描仓库全部 PR 评论，造成速率与成本失控。
- 让「仅在被 @ 时处理」在 GitCode 上退化为「处理所有评论」。

## 5. 约束与实测事实

### 5.1 CLI

- 命令名 `gitcode`；`GC_CONFIG_DIR` 可为不同账号保存独立配置（对应 `GH_CONFIG_DIR`）。
- `gitcode api` 自动补 `/api/v5`，路径风格接近 GitHub：`repos/{owner}/{repo}/issues/...`、`pulls/...`。
- `gitcode api user` 返回 `login`、`id`（字符串）、`email`，邮箱形如 `<hash>.<login>@noreply.gitcode.com`。
- 全局 flag `--no-interactive`、`--no-update-check` 适合代理调用。

### 5.2 已实测的响应形状（探针仓库 `dieudonne-assistant/dsh-superagent-probe`）

**通知** `GET /api/v5/notifications?all=true&per_page=100`：

```json
{"total":2,"list":[{
  "id":"dd9052df...","content":"用户【x】 于 合并请求 【Probe PR】中@了你","type":"mention","unread":true,
  "html_url":"https://gitcode.com/o/r/merge_requests/1?did=<discussion>&tid=<comment>",
  "actor":{"login":"x"},"repository":{"full_name":"o/r"},"created_at":"2026-12-10T18:29:42+08:00"}]}
```

差异：没有结构化的 `subject` / `reason` / `updated_at`；标题在中文 `content` 里；PR 路径是 `merge_requests`，不是 `pulls`。

**Issue**：`number` 是字符串；`state` 为 `open`；有 `html_url`、`created_at`、`updated_at`、`user.login`。

**PR 详情**：`state` 为 `open`；`head.ref`、`head.sha`、`head.repo.full_name`；`merged_at`；`html_url` 为 `.../merge_requests/N`；`mergeable_state` 是对象，含 `ci_state_passed`、`check_tasks_num`。

**评论**：
- Issue 评论列表：`[{id, body, user.login, target:{issue:{title,number}}, created_at, updated_at}]`。
- PR 评论（`/pulls/{n}/comments`）：`[{id, discussion_id, body, comment_type:"pr_comment"|"diff_comment", resolved, diff_position:{start_new_line,end_new_line}, reply:[...]}]`。
- 行内评论在 `diff_comment`，回复挂在 `reply` 数组；`pr reply <n> --discussion <id>` 添加回复。
- **没有仓库级 PR 评论流**：`/pulls/comments` 会把 `comments` 当作 PR 编号并报 400。只能逐 PR 读取。

**通知中的 @**：正文会被渲染成 Markdown 链接，如 `[@login](https://gitcode.com/login) ...`，不能只按字面 `@login` 匹配。

### 5.3 其他事实

- 空仓库无法直接建分支；先通过 `repo contents create` 落到默认分支。
- `repo branch create <name>` 需要显式 `--ref main`，否则报 `refs must not be empty`。
- 跨仓库 PR：`gitcode pr create -R upstream/repo --fork myfork/repo --head branch --base main`。
- 评审状态：`pr reviews` 只有审批/测试/指派名单，没有每条评审的时间戳，也没有独立 review 列表接口。
- Actions 使用独立的 v8 API；工作流路径是 `.gitcode/workflows/`。启用 Actions 需要浏览器会话 JWT，CLI 令牌无法开启。
- 智能体账号对未加入的仓库（包括 `dieudonne/ascend-deployer`）返回 403；读取上游前必须成为协作者或仓库公开可读。
- **Issue 与 MR 的编号各自独立**：探针仓库同时存在 Issue #1 和 MR #1。Thread / Channel 键必须带类型，不能沿用 GitHub 的 `github:<number>`。
- **仓库级 `issues/comments` 只覆盖 Issue 评论**，不包含 MR 评论；MR 评论只能通过 `pulls/{n}/comments` 逐 PR 读取。
- `notifications?since=<ISO>` 生效（未来时间返回 0）；`--include` 可用，但响应没有 ETag 头，不能依赖条件请求。
- 文件内容通过 `gitcode repo contents view <path> --ref <ref>` 读取，CLI 直接输出解码后的正文。
- 行内评论响应只有 `discussion_id`、`diff_position`（起止新行号）和 `reply`，**没有文件路径**。

## 6. 方案取舍

| 方案 | 做法 | 取舍 |
| --- | --- | --- |
| **A. 并列新增 `gitcode` Source（选用）** | 以 `github*.ts` 为模板新增 `gitcode*.ts`，共享纯工具；在现有 GitHub 专用接缝上增加 GitCode 分支 | GitHub 不动，交付快，符合 cookbook；代价是两套相似代码 |
| B. 抽象通用 git forge 层 | 把轮询、触发、频道参数化，两个平台做薄适配 | 重复少，但要改 GitHub 路径和大量测试，风险高 |
| C. 最小来源 | 只做通知 + 回复 + PR 跟随 | 快，但达不到「完整能力」 |

选用 A。只有当第三个代码托管平台出现时，再考虑把 A 中重复的部分提升为共享层。

## 7. 设计

### 7.1 文件与分层

新增，结构对照 GitHub：

| 文件 | 职责 |
| --- | --- |
| `src/sources/gitcode.ts` | kind 定义、配置 schema、字段、Policy、环境变量、轮询循环、Cordis 插件入口（导出 `./gitcode-watch`） |
| `src/sources/gitcode-trigger.ts` | Issue / PR / 评论 / 通知 → Trigger；地址与 URL 解析 |
| `src/sources/gitcode-channel.ts` | 回复 Issue 评论、PR 讨论、行内 discussion reply |
| `src/sources/gitcode-read.ts` | 仓库文件、Issue/PR 讨论分页、CI 快照、`gitcode/` 资源 |
| `src/sources/gitcode-pull.ts` | PR 跟随、fork 归属、合并/关闭、终端通知 |

`src/sources/poll.ts` 的游标、horizon、`pollThreads` 复用；不修改其语义。

### 7.2 部署与配置

GitHub 与 GitCode 都是可选的；一个部署至少配置一个 Source。`Deployment` 按来源分段，移除顶层 `repository`：

```ts
export interface GithubAccounts { repository: string; cli: string }
export interface GitcodeAccounts { repository: string; fork: string; cli: string }
export interface Deployment extends Machine {
  github?: { repository; cli; login; noreply }
  gitcode?: { repository; fork; cli; login; noreply }
  feishu?: FeishuBot
}
```

- 所有 GitHub 专用的 `deployment.repository` 改为 `deployment.github.repository`；`Commands.api` / `gh` 在未配置 GitHub 时抛出明确的错误，而不是解引用空值。
- `resolveDeployment` 拆成 `resolveGithub` 与 `resolveGitcode`，由 `Setup` 分别调用；只有对应 `sources.<kind>` 配置了 repository 时才解析该来源。
- 至少一个来源解析成功，Runtime 即启动；每个失败来源拥有自己的 setup 问题与 health，不阻塞其他来源。两者都未配置时才报 `repositoryUnset`。
- `SETUP_FIELDS` 增加 `gitcode: ['repository', 'fork', 'cli']`，保存时触发重启。
- `resolveGitcode(machine, gitcode, probe, path)`：
  1. `gitcode api user` → `login`，`id`，`email`（noreply 直接使用返回值）。
  2. `gitcode repo view <repository> --json` → 规范化 `full_name`、`default_branch`。
  3. `fork` 为空：验证上游可推送（与 GitHub 的 `permissions.push` 等价）；`fork` 非空：验证上游可读且 fork 存在、可推送。
  4. 上游读权限不足 → 该来源的 setup 问题，提示把智能体账号加入仓库协作者。
- 命令层新增 `Commands.gitcode()` 与 `Commands.gitcodeApi()`。`gitcodeApi` 只接受：
  - `repos/{gitcode.repository}/...` 与 `repos/{gitcode.fork}/...`（fork 非空时）；
  - 非仓库端点 `user`、`notifications`（含查询参数）。
  
  `repo view` 等需要跨仓库的调用走 `Commands.gitcode()` 的 CLI 子命令，不走 `gitcodeApi`；Actions v8 也走 CLI。现有 `api()` 的 GitHub 限制不变。
- GitCode 代码只读 `deployment.gitcode.repository`；GitHub 代码只读 `deployment.github.repository`。

### 7.3 Source kind

```ts
kind: 'gitcode'
title: GitCode
health: ['gitcode']
config: { repository, fork, cli, pollSeconds, failuresBeforeError,
          observeIssues, observePulls, observeComments, observeCi }
```

- `repository`：上游 `owner/name`。
- `fork`：可选；用于 fork + MR。
- `observe*`：与 GitHub 同名同义；默认关闭。
- `find`：`#12` / `12` 同时返回 `gitcode:issue:12` 与 `gitcode:mr:12` 两个候选；Issue / MR 页面 URL 各自解析到对应类型。
- `policy`：`allowed` 账号列表与 `bots` 列表，形状与 GitHub 相同；GitCode 的 bot 账号按 login 判断。
- `environment.variables`：
  - `DSH_SUPERAGENT_GITCODE_REPOSITORY`（上游）
  - `DSH_SUPERAGENT_GITCODE_FORK`（为空表示直接推送上游）
  - `DSH_SUPERAGENT_GITCODE_ACCOUNT`
  - `DSH_SUPERAGENT_GITCODE_COMMIT_EMAIL`
  - `DSH_SUPERAGENT_GITCODE_NUMBER`
  - `DSH_SUPERAGENT_GITCODE_PR_HEAD`：`<head repo full_name>:<head ref>`，例如 `fork/agent-x`
  - `DSH_SUPERAGENT_GITCODE_PR_SHA`：MR head 的 commit SHA
- `facts`：显示当前 `@login` 与 fork。

### 7.4 通知与轮询

每轮（默认 60 秒）：

1. **通知流**：`gitcodeApi('notifications?all=true&per_page=100' + since)`。
   - 过滤 `repository.full_name === gitcode.repository`。
   - 丢弃 `actor.login === gitcode.login`。
   - 解析 `html_url`：`/issues/<n>` 或 `/merge_requests/<n>`，带 `did` / `tid` 查询参数。
   - 拉取对应评论（`issues/{n}/comments` 或 `pulls/{n}/comments`），拿到真实 `body`、`user.login`、`created_at`、`discussion_id`。
   - `type === 'mention'` → `addressed: 'mention'`；其他类型先记录到 health detail，不生成 Trigger（见 7.10）。
2. **仓库级 Issue 流**（`observeIssues`）：`issues?state=all&sort=updated&direction=asc&per_page=100&updated_after=<cursor>`。
3. **仓库级 Issue 评论流**（`observeComments`）：`issues/comments?sort=updated&direction=asc&per_page=100&updated_after=<cursor>`。
4. **PR 流**（`observePulls`）：`pulls?state=all&sort=updated&direction=asc&per_page=100&updated_after=<cursor>`。
5. **PR 评论**（`observeComments`）：GitCode 没有仓库级接口。对第 4 步中本轮更新过的 PR（最多 20 个）读取 `pulls/{n}/comments`，按 `updated_at` 过滤；未在窗口内的 PR 留到下一轮。
6. **工单 PR**：对每个开着且跟随 PR 的工单读取 PR 详情与 CI 快照。
7. **已订阅 Thread**：复用 `pollThreads`，按 kind 读取 Issue/PR 的讨论分页。

游标规则：

- Issue / Issue 评论 / PR 流使用 `updated_after` 或 `created_at` 过滤，游标最多回退 5 秒，Trigger id 去重兜底；超过 `POLL_HORIZON_MS` 的旧事件丢弃。
- **PR 评论游标不能越过未处理的 PR**：每个游标保存 `{ since, pending: number[] }`。本轮最多处理 20 个 PR；只把 `since` 推进到已处理 PR 中最新的 `updated_at`，未处理的 PR 留在 `pending`，下一轮优先处理。`pending` 清空后才允许按常规推进。
- 通知流用 `since=<created_at>` + 5 秒重叠；同一评论的通知与仓库流会解析成同一个评论 Trigger id，因此重复接收是无操作。非评论类通知（如评审请求）用通知 id 派生 Trigger id。
- 不依赖 ETag / 304：GitCode 不返回 ETag，重复列表由游标与 Trigger 去重控制。

### 7.5 Trigger、Thread、Channel 映射

| 概念 | GitCode 映射 |
| --- | --- |
| Thread | Issue 为 `gitcode:issue:<n>`，MR 为 `gitcode:mr:<n>`；CI 分支为 `gitcode:ci:<branch>`。编号各自独立，必须带类型 |
| Actor | `user.login`（通知里为 `actor.login`） |
| Channel 地址 | `{ kind: 'issue' \| 'mr', number, discussion?, note?, url }`；`discussion` 用于行内回复 |
| Issue 正文 / 评论 | 正文 `key('gitcode', 'issue', number)`；评论 `key('gitcode', 'comment', id, updated_at)` |
| MR 正文 / 评论 | 正文 `key('gitcode', 'mr', number)`；评论同上，`meta.isPr = true` |
| 行内评论 | `comment_type === 'diff_comment'`，`meta.kind = 'inline'`，地址带 `discussion_id` |
| 通知 | 解析到具体评论后复用评论 Trigger id，保证与 observe 流不重复 |

- 正文 Trigger id **不含 `updated_at`**：Issue/PR 的正文编辑不应重新授权旧请求，与 `github-trigger.ts` 一致。评论才把 `updated_at` 计入 id。
- 仓库级 Issue 流按 `created_at` 判断「新」，而不是 `updated_after`；评论流与 PR 流按 `updated_at`。
- 行内评论没有文件路径，只有新行号。Thread 上下文与 `gitcode/` 资源因此以「PR diff + 行号」呈现；评估上下文可以读取 diff 后定位文件，但不保证精确到文件。

- 评论正文里的 `[@login](url)` 视为提及；`addressed` 只在 `mention` 或显式调用时设置。
- `at` 统一转为 `toISOString()`；GitCode 返回 `+08:00`。
- Channel 发送：
  - Issue 评论：`POST repos/{repo}/issues/{n}/comments`，正文尾部带 `<!-- dsh-superagent:<id> -->`，发送前扫描已有评论避免重试重复。
  - PR 普通评论：`gitcode pr comment <n> --body ...`，同样带 marker。
  - 行内讨论回复：`gitcode pr reply <n> --discussion <id> --body ...`；CLI 不支持 body 文件，正文过长时截断风险见 7.10。
  - 删除/锁定：`404/410` → `gone`，与 GitHub 一致。

### 7.6 PR 跟随与终止

- `agentPull`：PR 作者是智能体账号，且 `head.repo.full_name` 等于上游仓库（可直接推送）或配置的 fork。
- 分支规则沿用 `ticketBranch`：最后一段等于 `DSH_SUPERAGENT_NAME`。
- `claimPull` / `observePull` 复制 GitHub 语义；`source === 'gitcode'`。
- 合并/关闭：`threadClosed({source:'gitcode', id:'<n>'}, merged|closed, at)`。
- `pullEndNotices`：GitCode 终态通知使用 `gitcode.com/{repo}/merge_requests/<n>`，且跳过 `gitcode` 自己的 Channel（同 GitHub 跳过 GitHub Channel）。

### 7.7 CI

- 对工单 PR 的 `head.sha` 调用 `gitcode actions run list -R <repo> --commit <sha> --json`。
- 取最新一次 run；状态字段在实现时按真实响应校验。
- 只在「失败集合变化」时生成 Trigger：首次建立基线，之后失败→恢复各一次。
- 默认分支 CI 可复用同一逻辑，Thread 为 `gitcode:ci:<branch>`。
- 不使用 `mergeable_state.ci_state_passed` 作为唯一来源，因为它不给出失败项。

### 7.8 fork + MR 工作流

- `fork` 非空时：
  - 执行器 clone fork，添加上游 remote（prepare 命令由团队配置）。
  - 推送 `agent/<name>` 分支到 fork。
  - 用 `gitcode pr create -R <upstream> --fork <fork> --head agent/<name> --base <default>` 开跨仓库 MR。
  - `agentPull` 接受 `head.repo.full_name === fork`。
  - prompt skill 与 Delivery requirements 写明「不要直接推上游」。
- `fork` 为空时，行为与 GitHub 相同：推上游、开同仓库 PR。
- Setup 只验证权限，不自动创建 fork；创建 fork 是操作者步骤。
- `DSH_SUPERAGENT_GITCODE_PR_HEAD` 使用 `<head repo full_name>:<head ref>`，不假设上游存在 `refs/pull/<n>/head`。prepare 命令从 `https://gitcode.com/<head repo>.git <ref>` 拉取；`..._PR_SHA` 可直接用于 `git fetch <url> <sha>`。

### 7.9 跨模块接缝（必须逐一处理）

| 位置 | 改动 |
| --- | --- |
| `src/infra/commands.ts` | 新增 `gitcode` / `gitcodeApi`；GitHub 方法在未配置时抛出明确错误；`repository` 改读 `github.repository` |
| `src/infra/environment.ts` | 按已配置来源写 `gh` / `gitcode` shim 与 `credential "https://github.com"` / `"https://gitcode.com"`；清除 `GC_TOKEN` / `GITCODE_TOKEN`；`WORKER_COMMANDS` 增加 `gitcode`；`verifyEnvironment` 只校验已配置的 helper；阻塞命令提示不假设 `gh` 存在 |
| `src/deployment.ts` | `GitcodeAccountsSchema`、`resolveGithub` / `resolveGitcode`、可选 `Deployment.github`、`SETUP_FIELDS` |
| `src/app/setup.ts` | 按来源解析与报告 setup 问题；至少一个来源成功即启动 |
| `src/sources/host.ts` | 每个来源自己的 setup problem 与 health 文案 |
| `src/app/runtime.ts` | 构造可选的 GitHub / GitCode SourceContext；links、终态通知、assessment 读取按来源选择；没有 GitHub 时仍能启动 |
| `src/app/links.ts` | 解析 `gitcode.com/.../issues|merge_requests|pulls/N` |
| `src/app/resources.ts` | 新增 `gitcode/` 资源读取 |
| `src/app/cards.ts` | `pullOf` 按 Source 选择 PR 跟随 |
| `src/app/tools/executor.ts` | `orchestrator_report` 按工单来源选择 GitHub / GitCode 的 `readPull` + `claimPull`；工具描述按来源给出账号与分支规则 |
| `src/app/assessment.ts` | 仓库文件读取按触发来源选择 GitHub / GitCode |
| `src/app/prompts.ts` | `skill/gitcode` 内置部分；按配置决定是否注册 |
| `src/app/sessions.ts` | `bundledSkills.gitcode`；worker Session 先加载工单来源对应的 skill，另一个平台的 skill 明确写「本工单不在该平台」 |
| `src/sources/github.ts` | 工单来源为 `gitcode` 时，把 `DSH_SUPERAGENT_GITHUB_REPOSITORY` / `_ACCOUNT` / `_NUMBER` 等置空，避免 GitCode 工单误用 `gh` |
| `src/app/skill-files.ts` | 加载 `skills/dsh-superagent-gitcode/SKILL.md` |
| `src/app/migration.ts` | 仅在新设置/内置 skill 需要时升级 schema；不重写已有记录 |
| `cordis.patch.yml` | 插入 `dsh-superagent-gitcode`（默认 disabled） |
| `package.json` / `tsdown.config.ts` | 导出 `./gitcode-watch`、构建入口 |
| `prompts/cli.md` | 增加 GitCode CLI 使用规则（`gitcode`、`--no-interactive`、fork 推送） |
| `src/client/*` | kind 字段驱动表单；Deployment 页展示两个账号；中英文案 |

### 7.10 明确的缺口与取舍

- **通知类型未知**：只实测到 `mention`。其他类型（review request、assign）在实现时用真实账号补齐；未知类型不生成 Trigger，只写入 health detail，避免噪声。
- **MR 评论没有仓库级流**：`issues/comments` 只覆盖 Issue；`observeComments` 对 MR 的覆盖是「本轮更新过的 PR，最多 20 个」，用 `pending` 队列保证不丢，但延迟可能跨轮。这是与 GitHub 的已知差异，写进 skill 与面板提示。
- **行内评论没有文件路径**：只有 `diff_position`。Thread 上下文只能显示行号并结合 PR diff；不能像 GitHub 那样给出 `file:line`。
- **没有评审事件流**：审批状态只作为 PR fact，不单独生成 Trigger；评论与行内讨论仍是主要输入。
- **Actions 形状未实测**：CLI 能列出 run，但探针仓库无法启用 Actions。实现时先按 run 级别建模，真实字段再收紧 schema。
- **`pr reply` 无 body 文件**：长回复只能走 argv；在 Outbox 层对超长文本分段，或改用 API POST（实现时验证）。
- **403 而非 404**：无权限仓库返回 403，setup 与轮询要把它当作「需要人处理」而不是临时故障。
- **Issue 与 MR 编号独立**：所有键都带类型；这是新增 Source 的存储约定，不影响已有 GitHub 记录。

### 7.11 提示词与面板

- 新增 `skills/dsh-superagent-gitcode/SKILL.md`：账号、仓库、fork、MR 流程、评论地址、`gitcode` 命令、不要把 token 放进参数。
- `prompts/cli.md` 增加 GitCode 段；`skill/gitcode` 与 `skill/github` 平行，按是否配置 GitCode 注册。
- Delivery requirements 增加「配置 fork 时推 fork、开跨仓库 MR」一句；提交身份用 `DSH_SUPERAGENT_GITCODE_COMMIT_EMAIL`。
- 面板无需专用页面：`source.tsx` 读取 kind 的 `fields`；Deployment 页增加 GitCode 账号与 fork 的只读展示；`locale/en.json`、`locale/zh.json` 补键。

### 7.12 迁移

- 设置中新增 `sources.gitcode` 块；现有配置按默认值解析，不需要重写。
- 内置 skill 列表变化可能要求 schema 11 → 12；若 `Prompts` 的默认部分需要落库，则加一步迁移，否则不升。
- 不触碰现有 `github` 记录、游标或工单。

## 8. 测试

新增，对照 GitHub 测试：

- `tests/gitcode-source.spec.ts`：通知解析、仓库流、评论、错误与健康、自消息过滤。
- `tests/gitcode-trigger.spec.ts`：Issue/PR/评论/行内的 Trigger 与 Thread 映射，URL 解析。
- `tests/gitcode-channel.spec.ts`：回复、marker 去重、`gone`。
- `tests/gitcode-pull.spec.ts`：claim/observe、fork 归属、合并关闭、终态通知。
- `tests/gitcode-read.spec.ts`：讨论分页、仓库文件、CI 快照。
- `tests/deployment.spec.ts` / `tests/environment.spec.ts`：GitCode 账号解析、可选 GitHub、GitCode-only 启动、shim 与 credential helper。
- `tests/index.spec.ts` / `tests/runtime.spec.ts`：只有 GitCode 配置时 Runtime 正常启动，GitHub 相关路径不被调用。
- `tests/tools.spec.ts` / `tests/runtime.spec.ts`：GitCode 工单的 `orchestrator_report`。
- `tests/panel-source.spec.tsx`：GitCode 表单。
- 更新 `tests/bundle-patch.spec.ts`、`tests/locales.spec.ts`、`tests/model-surface.spec.ts`。
- `docs/007-architecture.md` 的 Modules / Tests 表补新文件（`tests/docs.spec.ts` 强制）。

## 9. 验收

1. 在探针仓库里：人类账号 @ 智能体 → 一分钟内出现候选 Ticket；智能体回复到同一 Issue/PR 讨论。
2. 一个**只配置 GitCode**的 profile 能启动，`scripts/dsh-superagent status` 退出 0；不存在的 GitHub 配置不产生 setup 问题。
2. 行内评审评论可被接收，回复落在同一 discussion。
3. 智能体开的 PR 自动与工单绑定；合并/关闭后工单收到终态。
4. CI 失败与恢复各产生一次 Trigger（探针仓库启用 Actions 后验证）。
5. fork 模式：改动只出现在 fork，MR 指向 `dieudonne/ascend-deployer` 上游。
6. `pnpm check` 全绿，GitHub 现有测试无回归。

## 10. 待验证项（实现前/中）

- 非 `mention` 通知的 `type` 取值与字段。
- `actions run list --json` 的真实字段与状态枚举。
- `/pulls/{n}/comments` 的分页与 `updated_after` 语义。
- `pr reply` 的正文长度上限。
- GitCode 的速率限制与 `X-RateLimit-*` 头。
- `repo view --json` 是否返回 push 权限；若没有，需用其他端点判断 fork 可写。
