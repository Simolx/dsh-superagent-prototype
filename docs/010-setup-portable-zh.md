# 010 可移植配置手册（中文）

本手册写给**另一台主机上的 Claude Code（或任何编码 agent）**：读完它，配合操作员完成少量只有人能做的步骤（登录、输入 secret、在浏览器里授权），就能把 dsh-superagent 配置到可运行。它不假设你读过本仓库的其他文档；需要深入时再按链接读。面向运营者的日常说明见 [009 使用说明](009-usage-zh.md)。

> 先读 [000 理念](000-philosophy.md) 和 [006 部署](006-deployment.md)。本手册把 006 的步骤按“可执行、可判定”重写，并补上本版本实际验证过的差异；两者冲突时，以本手册的**已验证值**和 006 的原理为准，并在执行记录里写明你选了哪条。

## 支持矩阵

| 宿主 | 状态 | 说明 |
| --- | --- | --- |
| macOS | ✅ 已验证 | 第 3 节 Homebrew |
| Linux（Debian/Ubuntu） | ✅ 已验证 | 本机 Docker `debian:latest` 已走通机械步骤（Docker 验证本身是可选步骤，见附录 C） |
| WSL2（Ubuntu/Debian） | ✅ 推荐给 Windows | 按 Linux 步骤；仓库放 WSL 文件系统，不要放 `/mnt/c` |
| Windows 原生 | ❌ 不支持 | 服务脚本依赖 `fcntl`、`tmux`、`ps`、`sh`；`stateDir` 要求 Unix 绝对路径 |
| 其他 Linux 发行版 | ✅ 视依赖 | 装等价的 `procps`/`lsof`/`tmux`/`python3`/`gh`/`jq` |

**Windows 用户**：请用 WSL2。Claude Code 即使跑在 Windows 原生，也可以通过 `wsl.exe -d <DISTRO> -- bash -lc '...'` 执行下面的 Linux 步骤，或在 WSL 里直接打开 Claude Code。原生 Windows 不是本手册的支持路径；硬走会遇到 `ImportError: No module named fcntl`、`ps` 参数不兼容、`stateDir` 盘符路径被 schema 拒绝等问题。

## 0. 执行者须知

- **一次只问一个问题**，等操作员回答再问下一个。能由探针回答的，不要问。
- **先收集答案，再给一次完整计划**；操作员确认后才执行。不要把 secret 放进聊天、命令历史、仓库或文档。
- **不要覆盖已有 profile**。如果 `~/.dsh/profiles/<PROFILE>` 已存在，只改 `cordis.patch.yml`，并先读 006 的 Upgrade。
- 每一步都有“通过标准”。实际输出不匹配就停下，按第 11 节定位；不要用改测试或改文档的方式“让它通过”。
- 安装命令尽量幂等：先 `command -v` / `test -f`，再安装。
- 本手册的占位符用 `<...>` 表示；执行前替换成实际值，不要把占位符原样写入配置。

## 1. 决策清单（先问清）

| # | 问题 | 默认建议 | 为什么 |
| --- | --- | --- | --- |
| 1 | 主机 OS 与包管理器？ | macOS（Homebrew）、Debian/Ubuntu（apt）或 WSL2（Ubuntu） | 决定第 3 节的安装命令；Windows 原生不支持 |
| 2 | DSH 版本与来源？ | 使用已安装的 DSH CLI（例如 Desktop 自带 `dsh`），满足 `engines.dsh`（当前 `^0.4.0-rc.2`） | 决定第 3、5、7 节 |
| 3 | 模型 provider、base URL、模型 id、key 的环境变量名？ | 复用操作员已有的 OpenAI/Anthropic 兼容网关 | 决定 `cordis.patch.yml` 的 `llm-pi-ai` |
| 4 | 代码托管平台？ | GitHub（本原型唯一开箱即用） | 非 GitHub 见第 12 节，必须停 |
| 5 | 仓库 `owner/name`？ | 操作员指定 | 填 `source:github` 与 prepare |
| 6 | 专供 agent 的 GitHub 账号？ | 独立账号，不用操作员本人 | 决定 `gh-agent` 与 commit 身份 |
| 7 | IM 平台与 bot？ | 飞书/Lark；其他 IM 见第 12 节 | 决定 `lark-bot` 与 `source:feishu` |
| 8 | 飞书群名/`oc_…`，以及谁可以发起？ | 固定 `allowed` 名单，面板可改 | 填 Source 与 Policy |
| 9 | auto-merge？ | 否，人合并 PR | 决定 Delivery requirements |
| 10 | 每个 Ticket 的 clone/checkout 根？ | `<CLONE_DIR>`，例如 `$HOME/src/<REPO>` | 决定 `executor.prepare` |
| 11 | 是否用 Docker（`debian:latest`）做隔离验证？ | **默认否；只有操作员明确同意才执行** | 会拉镜像、占磁盘/网络；不是安装的必要步骤 |

## 2. 预检

在目标主机上运行，保存输出：

```sh
uname -srm
node -v; pnpm -v; git --version; tmux -V; python3 --version
python3 -c 'import fcntl' && echo unix-service-ok
ps --version 2>&1 | head -1
gh --version | head -1; dsh --version; lark-cli --version
gh api user --jq .login
test -e "${DSH_HOME:-$HOME/.dsh}/profiles/<PROFILE>" && echo profile-exists || echo profile-absent
grep -l -E 'id: dsh-superagent\b' "${DSH_HOME:-$HOME/.dsh}"/profiles/*/cordis.patch.yml 2>/dev/null
lsof -nP -iTCP:<PORT> -sTCP:LISTEN 2>/dev/null | head -3
```

`python3 -c 'import fcntl'` 和 `ps --version` 用来确认这是 Unix 环境；WSL/Linux 应通过，原生 Windows 会失败。

| 项 | 要求 | 不满足时 |
| --- | --- | --- |
| Node | `^24.22.3 \|\| >=26.13.1` | 第 3 节安装 |
| pnpm | 能运行 `pnpm install` | `corepack enable && corepack prepare pnpm@11.7.0 --activate` |
| git | ≥ 2.32 | 升级；旧版不读 dsh-superagent 写的 credential 配置 |
| tmux | 任意可用版本 | 安装 |
| Python | ≥ 3.8 | 安装；服务脚本是 Python |
| gh | ≥ 2.48 | 安装 |
| DSH | 满足 `engines.dsh`（当前 `^0.4.0-rc.2`，例如 Desktop CLI 0.4.0-rc.2） | 第 3 节；使用已安装的 CLI，不安装全局命令 |
| lark-cli | 官方版，有 `config`/`auth` 子命令 | 第 3 节；沙箱内置副本不算 |
| 已有 profile | **`<DSH_HOME>/profiles/<PROFILE>` 目录存在**时只升级，不重建；插件行只是辅助探测 | 读 006 Upgrade，只改 `cordis.patch.yml` |
| Unix 服务环境 | `python3 -c 'import fcntl'` 成功、`ps --version` 可用 | 原生 Windows 不支持，改用 WSL2（第 3 节） |

> **版本注意**：本 checkout 已适配 DSH 0.4.0-rc.2，要求 `engines.dsh` 为 `^0.4.0-rc.2`；0.3.0 及更早版本不再兼容。安装前先用 `dsh --version` 确认现有 CLI 版本。

## 3. 版本与依赖

### macOS

```sh
brew install node pnpm git tmux python gh jq
```

### Debian / Ubuntu

```sh
apt-get update
apt-get install -y curl ca-certificates git tmux python3 jq procps lsof wget
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
corepack enable && corepack prepare pnpm@11.7.0 --activate
# GitHub CLI：先试 apt 的 gh；低于 2.48 时用官方源
apt-get install -y gh || true
if ! gh --version 2>/dev/null | head -1 | awk '{print $3}' | awk -F. '{exit !($1>2 || ($1==2 && $2>=48))}'; then
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg
  chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list
  apt-get update && apt-get install -y gh
fi
```

`procps` 提供 `ps`（服务脚本需要），`lsof` 用于端口检查。

### WSL2 / Windows

- Windows 上先 `wsl --install -d Ubuntu`；然后在 WSL 里按上面的 Debian/Ubuntu 步骤安装。
- **仓库、stateDir、clone 都放在 WSL 文件系统**（`/home/<user>/...`），不要放 `/mnt/c/...`：性能差，权限和换行符问题多。
- `stateDir` 必须是 `/home/...` 这样的 Unix 绝对路径；原生 Windows 的 `C:\...` 会被 schema 拒绝。
- Windows 浏览器访问 WSL 里的服务用 `http://localhost:<PORT>`；若不通，在 WSL 里 `hostname -I` 查地址，并检查 Windows 防火墙/WSL 转发。
- **原生 Windows 不支持本手册的服务脚本**（`fcntl`、`tmux`、`ps`、`sh`）。Claude Code 跑在 Windows 原生时，用 `wsl.exe -d Ubuntu -- bash -lc '...'` 驱动 WSL，或在 WSL 里直接打开 Claude Code。

### 其他 Linux

保证这些命令可用：`node >= 22.19`、`pnpm`、`git >= 2.32`、`tmux`、`python3`、`gh >= 2.48`、`procps`、`lsof`、`jq`、`curl`。例如：

- Fedora：`sudo dnf install git tmux python3 procps-ng lsof gh nodejs npm jq curl`
- Arch：`sudo pacman -S git tmux python procps-ng lsof github-cli nodejs npm jq curl`

本手册不安装全局命令或用户级命令；所有辅助脚本都放在项目 checkout 的 `.local/bin/`（已 gitignore），不加入 `PATH`。

### DSH

使用操作员环境中已经安装好的 `dsh`（例如通过 DeepSeek Harness Desktop 安装的命令行工具）：

```sh
dsh --version   # 应满足 package.json 的 engines.dsh（当前 ^0.4.0-rc.2，例如 0.4.0-rc.2）
```

如果 `dsh` 不在 `PATH`，用现有安装的绝对路径调用它；本手册不执行 `npm install -g`，也不写入用户级命令目录。

### lark-cli

需预先安装官方 `lark-cli`，并确认它可用：

```sh
lark-cli --version
lark-cli config --help
```

`lark-cli --version` 应输出版本号；`lark-cli config --help` 必须存在。006 的 Feishu 集成测试于 1.0.90；1.0.100 的**子命令表面**已检查（`config init`、`strict-mode`、`im +chat-list`、`im +chat-messages-list`、`im +chat-members-list`、`im +messages-mget`、`im +messages-reply`），但**未做带 App 凭据的真实调用验证**。若输出格式漂移，先钉 1.0.90 再试。

## 4. 账号与凭据

### 4.1 agent GitHub 账号

1. 操作员创建/指定一个**专供 agent** 的 GitHub 账号，并给它目标仓库的写权限（协作人或 owner）。
2. 创建项目内 wrapper（不改操作员自己的 gh 登录，也不安装到全局或用户命令目录）：

```sh
cd <REPO_DIR>
mkdir -p .local/bin
cat > .local/bin/gh-agent <<'EOF'
#!/bin/sh
GH_CONFIG_DIR="$HOME/.config/gh-agent" exec gh "$@"
EOF
chmod +x .local/bin/gh-agent
```

3. 操作员在终端完成登录（浏览器/device flow；不要代替操作员输入密码）：

```sh
.local/bin/gh-agent auth login
.local/bin/gh-agent api user --jq .login
```

通过标准：输出 agent 账号的 login；`.local/bin/gh-agent api repos/<OWNER>/<REPO> --jq .permissions.push` 为 `true`。面板/settings 里的 CLI 字段填该 wrapper 的绝对路径 `<REPO_DIR>/.local/bin/gh-agent`。

### 4.2 飞书 / Lark bot（可选）

1. 操作员在开放平台创建自建应用，开启 **bot** 能力；授予接收消息事件、读取/发送群消息、读取群成员等权限，发布版本。
2. 建一个只允许 bot 身份的 `lark-cli` 配置目录：

```sh
LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" \
  lark-cli config init --app-id <cli_…> --app-secret-stdin --brand feishu
LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent" \
  lark-cli config strict-mode bot --global
```

App Secret 由操作员在 stdin 输入；不要粘到聊天。

3. 创建项目内 wrapper：

```sh
cd <REPO_DIR>
mkdir -p .local/bin
cat > .local/bin/lark-bot <<'EOF'
#!/bin/sh
export LARKSUITE_CLI_CONFIG_DIR="$HOME/.lark-cli-dsh-superagent"
exec lark-cli "$@"
EOF
chmod +x .local/bin/lark-bot
```

通过标准：

```sh
.local/bin/lark-bot config show          # 有 appId
.local/bin/lark-bot config strict-mode   # 含 bot
.local/bin/lark-bot auth status          # bot status 为 ready
```

4. 操作员把 bot 拉进目标群。用 `.local/bin/lark-bot im +chat-list --page-all --page-size 100` 找 `oc_…`；用 `.local/bin/lark-bot im +chat-members-list --chat-id <oc_…> --page-all --member-types user` 找成员的 `ou_…`。面板/settings 里的 CLI 字段填 `<REPO_DIR>/.local/bin/lark-bot`。

### 4.3 模型 provider

`superagent` 需要可用模型才能执行工作，但安装时的默认规则是**只继承已有 DSH profile 的模型**：

- 安装时先检查 `${DSH_HOME:-$HOME/.dsh}/profiles/web/cordis.patch.yml`，再检查 `.../profiles/desktop/cordis.patch.yml`。
- 如果某个 profile 配置了 `agent-default-model`（provider 和 model），把该 `agent-default-model` 条目以及其 `llm-pi-ai` 中对应 provider 的定义复制到 `superagent` 的 `cordis.patch.yml`，使 superagent 默认使用相同模型。
- 如果 `web` 和 `desktop` 都没有配置模型，**不要给 `superagent` 添加任何 `llm-pi-ai` 或 `agent-default-model` 配置**；之后由操作员自行配置模型。
- 不要从 Claude Code 或其他 agent 的配置文件读取模型或凭据。

模型密钥仍由操作员通过 DSH 自身的渠道提供：

- **DSH 凭据存储**：把 `apiKeyEnv` 引用的名字（如 `<API_KEY_ENV>`）对应的 key 存在 `$DSH_HOME/.credentials.yaml` 的 `refs` 下（可由 DSH 面板或操作员维护）。DSH 会按 `credentials.yaml > 进程环境 > cwd/.env > $DSH_HOME/.env` 的顺序解析引用。
- **DSH 面板配置**：启动后在 Settings → Models/Account 里配（如果该 DSH 版本提供）。
- **操作员进程环境**：由操作员在启动服务的 shell 中导出 `apiKeyEnv` 指定的变量。`tmux` 新 pane 继承的是 tmux server 的环境；若 tmux server 已存在，先 `tmux set-environment -g <API_KEY_ENV> "<值>"`。**不要**把 key 写进 `cordis.patch.yml`、prompt、仓库或文档。

通过标准：如继承了模型或操作员已配置模型，启动后 `models` 健康为 `ready`，且一个真实 Ticket 能完成一次模型调用；如果两个参考 profile 都没有模型，则确认 `superagent` 的 `cordis.patch.yml` 中没有 model 条目。

## 5. DSH profile

本手册用 `<REPO_DIR>` 表示 dsh-superagent 的 checkout 根目录（里面有 `package.json` 和 `scripts/`）。

```sh
dsh --version   # 0.4.0-rc.2 或更高（满足 engines.dsh）
cd <REPO_DIR>
pnpm install
pnpm build
```

创建 profile（仅新装）。先用目录存在性挡住误覆盖：

```sh
test -e "${DSH_HOME:-$HOME/.dsh}/profiles/<PROFILE>" && { echo "profile exists; stop and follow 006 Upgrade"; exit 1; }
dsh <PROFILE> --from-default-profile web --dump-config > /dev/null
dsh plugin --profile <PROFILE> add "link:$PWD"
```

通过标准：

```sh
dsh --profile <PROFILE> --dump-config | grep -n dsh-superagent | head
```

应看到 `dsh-superagent`、`dsh-superagent-github`、`dsh-superagent-feishu`、`dsh-superagent-worker`、`dsh-superagent-router`。

> `link:` 在部分 pnpm 版本会警告“linked dependency 不会从目标 node_modules 解析 peerDependencies”。如果运行时加载失败，改用 `file:` 重装，或在 profile 级补 peer 解析；不要为此改原型的 `package.json`。

## 6. 机器配置

把 `${DSH_HOME:-$HOME/.dsh}/profiles/<PROFILE>/cordis.patch.yml` 写成（替换 `<...>`；GitHub-only 时删掉 `dsh-superagent-feishu` 条目）：

```yaml
# 默认只写以下配置；不要在 profile 的 cordis.patch.yml 中添加任何 model 配置。
# 仅当现有 web 或 desktop profile 已配置 model 时，按 4.3 节复制其 agent-default-model 和对应 provider。
- id: webserver
  config:
    host: 127.0.0.1
    port: <PORT>
- id: dsh-superagent
  config:
    stateDir: <ABS_STATE_DIR>
# 启用 GitCode 时才保留：
# - id: dsh-superagent-gitcode
#   disabled: false
# 启用飞书时才保留：
# - id: dsh-superagent-feishu
#   disabled: false
```

要点：

- `stateDir` 必须是 Unix 绝对路径（macOS `/Users/...`、Linux/WSL `/home/...`）；原生 Windows 的 `C:\...` 会被 schema 拒绝。数据库、锁、worker shim、agent 的 git 配置和默认 Ticket 目录都在这里。升级前备份 `<stateDir>/orchestrator.sqlite`。
- `webserver.port` 与服务的健康检查 URL 必须一致；改端口后同步 `DSH_SUPERAGENT_URL`。
- 启用 GitCode 时保留 `dsh-superagent-gitcode` 的 `disabled: false`；启用飞书时保留 `dsh-superagent-feishu` 的 `disabled: false`。GitHub Source 默认启用。
- 配置键写错会导致启动失败；日志会指出键名。
- **默认不要在 profile 的 `cordis.patch.yml` 中添加任何 model 配置**（不要写 `llm-pi-ai` 或 `agent-default-model`）。唯一例外：现有 `web` 或 `desktop` profile 已配置模型时，按 4.3 节复制相同的模型配置；两个 profile 都未配置模型时，不添加任何模型，更不要添加其他 agent 的模型。本文档不记录本机的 provider、模型名、baseURL 或凭据。

通过标准：`dsh --profile <PROFILE> --dump-config` 退出 0，输出含 `stateDir`、`port`。

## 7. 启动

直接从项目 checkout 运行服务管理脚本，不需要安装任何全局或用户级命令：

```sh
cd <REPO_DIR>
scripts/dsh-superagent start
scripts/dsh-superagent status; echo exit=$?
```

模型 key 如已配置模型，由 DSH 自己的凭据存储 `$DSH_HOME/.credentials.yaml`（第 4.3 节）或操作员显式导出的进程环境提供；脚本不读取 Claude Code 或其他 agent 的配置。服务在独立 tmux 会话 `dsh-<profile>` 中运行。

首次启动可能退出 3，`setup.problem` 指向尚未保存的账号/仓库；这是正常的。日志在 `<REPO_DIR>/.artifacts/dsh-superagent-<PROFILE>-*.log`。

> 如果桌面版 DSH 的进程名是 `DeepSeek Harness`，服务脚本已允许 `DeepSeek`，可直接识别 Desktop CLI 启动的服务；升级或迁移 checkout 后跑 `tests/service-script.spec.ts` 验证。

## 8. Settings（管理 API）

端点：`http://127.0.0.1:<PORT>/orchestrator/api/`，必须带 `x-orchestrator-request: 1`，Host 必须是 `127.0.0.1:<PORT>` 或 `localhost:<PORT>`。保存用 `GET settings` 的 revision；冲突返回 409，重新读即可。

顺序：`source:github` → `source:feishu` → `policy` → `executor` → `prompts`。**GitHub-only 时跳过 8.2 和 8.3 的飞书子句。** 每个小节独立复制，`api=` 在每一块都重新赋值，避免分 shell 执行时变量丢失。

### 8.1 GitHub Source

```sh
api=http://127.0.0.1:<PORT>/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' "$api/settings" | jq -r '.sources[] | select(.id == "github") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/settings/source:github" \
  -d "{\"value\":{\"enabled\":true,\"config\":{\"repository\":\"<OWNER/REPO>\",\"cli\":\"<AGENT_CLI>\"}},\"revision\":$rev}" | jq .
```

`restarting: true` 表示服务在重启；等 `status` 不再返回 3、且 `setup` 为 `null`，再发下一个请求。

### 8.2 飞书 Source（可选）

先只填 CLI，确认 Source 真正可用；再填群：

```sh
api=http://127.0.0.1:<PORT>/orchestrator/api
rev=$(curl -s -H 'x-orchestrator-request: 1' "$api/settings" | jq -r '.sources[] | select(.id == "feishu") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/settings/source:feishu" \
  -d "{\"value\":{\"enabled\":true,\"config\":{\"cli\":\"<BOT_CLI>\"}},\"revision\":$rev}" | jq .
```

确认：

```sh
curl -s -H 'x-orchestrator-request: 1' "$api/state" \
  | jq '{feishu: .health.feishu.state, problem: .setup.feishuProblem}'
```

必须是 `feishu: "ready"`。`problem: null` 但 `feishu: "paused"` 只说明没有 setup 报错，不代表 bot 可用。通过后再填群：

```sh
rev=$(curl -s -H 'x-orchestrator-request: 1' "$api/settings" | jq -r '.sources[] | select(.id == "feishu") | .revision')
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/settings/source:feishu" \
  -d "{\"value\":{\"enabled\":true,\"config\":{\"cli\":\"<BOT_CLI>\",\"chats\":[{\"chatId\":\"<oc_…>\",\"name\":\"<CHAT_NAME>\",\"listen\":\"mentions\"}],\"directMessages\":true,\"otherChats\":\"none\"}},\"revision\":$rev}" | jq .
```

`listen: "all"` 会接收群内全部消息，需要 bot 有读取全部消息的权限；默认用 `mentions`。

### 8.3 Policy

保留 `GET settings` 里的 `rules`，只改 `sources`。GitHub-only：

```sh
api=http://127.0.0.1:<PORT>/orchestrator/api
curl -s -H 'x-orchestrator-request: 1' "$api/settings" > /tmp/settings.json
rev=$(jq '.blocks.policy.revision' /tmp/settings.json)
value=$(jq -c '.blocks.policy.value
  | .sources.github.allowed=[{"id":"<GITHUB_REQUESTER>"}]' /tmp/settings.json)
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/settings/policy" -d "{\"value\":$value,\"revision\":$rev}" | jq .
```

加飞书时，在同一段 jq 里再加一行：

```sh
value=$(jq -c '.blocks.policy.value
  | .sources.github.allowed=[{"id":"<GITHUB_REQUESTER>"}]
  | .sources.feishu.allowed=[{"id":"<ou_…>","name":"<NAME>"}]' /tmp/settings.json)
```

允许名单可后续在面板 **Settings → Eval → On each Source** 修改；不需要 `syncChat` 时保持空。`observe` 是默认接受模式；确认行为稳定后再考虑 `auto`。

### 8.4 Execution

```sh
api=http://127.0.0.1:<PORT>/orchestrator/api
git clone https://github.com/<OWNER/REPO>.git "<CLONE_DIR>"   # 仅第一次
curl -s -H 'x-orchestrator-request: 1' "$api/settings" > /tmp/settings.json
rev=$(jq '.blocks.executor.revision' /tmp/settings.json)
value=$(jq -c --arg clone "<CLONE_DIR>" '.blocks.executor.value
  | .directory=""
  | .prepare=("git -C \"" + $clone + "\" fetch --no-tags \"https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git\" \"${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET\" && git -C \"" + $clone + "\" worktree add -b \"agent/$DSH_SUPERAGENT_NAME\" \"$DSH_SUPERAGENT_DIR\" \"refs/dsh-superagent/$DSH_SUPERAGENT_TICKET\"")
  | .blockedCommands=["<PERSONAL_CLI>"]' /tmp/settings.json)
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/settings/executor" -d "{\"value\":$value,\"revision\":$rev}" | jq .
```

`<CLONE_DIR>` 是本地 clone 的绝对路径，默认可取 `$HOME/src/<REPO>`；在 WSL/Linux 上同样用 `$HOME`，不要用 `/mnt/c` 或盘符路径。`prepare` 命令由 `sh` 执行，所以原生 Windows 不支持；WSL 里正常。

`<PERSONAL_CLI>` 填操作员自己的 CLI 名称（例如登录个人账号的 `gh-personal`）。worker 的 shim 已经把 `gh` 和 `lark-cli` 指向 agent/bot 凭据，所以不要把这两个名字本身列进去；要列的是其他个人 CLI。没有要列的就把 `blockedCommands` 设为 `[]`。

### 8.5 Prompts

```sh
api=http://127.0.0.1:<PORT>/orchestrator/api
curl -s -H 'x-orchestrator-request: 1' "$api/prompts" > /tmp/prompts.json
base=$(jq '.current.revision' /tmp/prompts.json)
config=$(jq -c '.current.config' /tmp/prompts.json)
curl -s -X PUT -H 'x-orchestrator-request: 1' -H 'content-type: application/json' \
  "$api/prompts" -d "{\"config\":$config,\"baseRevision\":$base}" | jq .
```

默认 `delivery` 没有命名 merge CLI，因此“a person merges every PR”；不需要 auto-merge 时保留默认或删掉 auto-merge 段落。commit 作者默认是 agent 账号的 noreply 地址；要换作者，在 Delivery requirements 里写明姓名/邮箱。

## 9. 验证

1. `scripts/dsh-superagent status` 退出 0，`setup` 为 `null`，`errors` 为空。
2. 面板 `http://127.0.0.1:<PORT>` 可打开，侧栏有 **Superagent**。
3. 模型 provider 的 `apiKeyEnv` 在 `$DSH_HOME/.credentials.yaml`（或操作员进程环境）中可解析；确认 `models` 健康为 `ready`。
4. 从允许名单的 GitHub 账号新建 Issue 或发评论：`@<AGENT_LOGIN> <一句可验证的请求>`。
5. 1–2 分钟内 Overview/Execution 出现 Ticket；Executor 回复，GitHub 消息以 `This is by an automated agent, not a human` 开头。
6. 飞书（如启用）：在群里 `@bot 你好`，1 分钟内 Source 统计增加；用 `GET state` 确认 `health.feishu.state` 为 `ready`，并检查 `GET sources` 里 Feishu 的 `state`。`setup.feishuProblem` 为 `null` 但 `health.feishu` 为 `paused` **不算通过**。
7. 检查 `worker` 健康：如果出现第 2 节所述版本不兼容，升级/切换 DSH 后重启服务。
8. Docker 验证是**可选步骤**：只有操作员明确同意才按附录 C 执行；默认跳过。不要自行决定拉镜像或启动容器。

## 10. 升级与回滚

1. 等没有 Executor 在跑。
2. 备份 `<stateDir>/orchestrator.sqlite`。
3. `git pull && pnpm install && pnpm build`。
4. `scripts/dsh-superagent restart`，看 `status`。

数据库被新版本迁移后不能回退；回滚需要升级前的备份。升级 DSH 或原型后重查 `worker` 健康和 `status`。

## 11. 故障排查

| 现象 | 原因 / 修复 |
| --- | --- |
| `setup.problem` 为 `repositoryUnset` | 保存 `source:github` 的 `repository` |
| `agentCliUnset` / `agentCliMissing` | 保存 `cli` 的绝对路径，或确保命令在 PATH |
| `agentCliSignedOut` | `gh-agent auth login` |
| `@… cannot push to …` | 给 agent 账号目标仓库写权限 |
| `The Feishu bot is not a member of the chat` | 在群设置里把 bot 加进去，再试 |
| `The bot lark-cli allows user identities` | `lark-cli config strict-mode bot --global` |
| `The bot lark-cli does not work` | 检查 `lark-bot config show` / `auth status` |
| Ticket 失败在 prepare | 手工执行 `executor.prepare`；检查 clone、ref、worktree 路径 |
| 模型调用失败 / 轮换 key 后仍用旧值 | 检查 DSH 凭据存储 `$DSH_HOME/.credentials.yaml` 中 `apiKeyEnv` 引用的值（或操作员进程环境）；更新后重启服务 |
| `worker` 报 `AggregateError: Stopping the background work` | 服务使用的 DSH 版本过旧；升级到 `engines.dsh` 范围内的 0.4.0-rc.2+ |
| `status` 退出 2 | 某部件报错，重启不修；看 `errors` 的部件和 detail |
| `status` 退出 3 | setup 等待；看 `setup` |
| `status` 显示 `pids: []` 但面板能开 | 桌面版进程名 `DeepSeek Harness`；本仓库脚本已允许 `DeepSeek`，旧 checkout 需补或使用包含该修复的 checkout |
| 面板 “Failed to load plugins” | DSH 升级后重启；确认运行时版本 |
| 误把已有 profile 重建 | 第 5 节先用 `${DSH_HOME:-$HOME/.dsh}/profiles/<PROFILE>` 目录存在性挡住；重建会删除 `cordis.patch.yml` |
| `ImportError: No module named fcntl` / `ps` 参数不兼容 / `tmux: command not found` | 你在原生 Windows；改用 WSL2（第 3 节） |
| `stateDir` 用 `C:\...` 被拒绝 | 改成 `/home/<user>/...`（WSL/Linux）或 `/Users/...`（macOS） |
| Windows 浏览器打不开 WSL 的服务 | 用 `http://localhost:<PORT>`；不通时在 WSL 里 `hostname -I` 查地址并检查 Windows 防火墙 |

更多症状见 [006 部署](006-deployment.md) 的 Troubleshooting。

## 12. 平台适配层（预留其他 IM 与代码托管）

**先明确边界**：本原型实现了 **GitHub**、**GitCode** 和 **飞书/Lark** 三个 Source。其他平台**不能通过改配置接入**，需要新增 Source（代码改动）。本节说明新增时要配置什么、依赖哪些能力，方便后续实现；它不是“开箱即用”的承诺。

### 12.1 能力矩阵

| 平台 | 状态 | 说明 |
| --- | --- | --- |
| GitHub | ✅ | 通知、Issue/PR 讨论、CI、PR 合并/关闭、review thread |
| GitCode | ✅ | 通知、Issue/MR 讨论、CI、MR 合并/关闭 |
| 飞书 / Lark | ✅ | 群、私聊、话题、图片、成员同步 |
| GitLab | ❌ | 需新增 Source；MR/CI/review 语义与 GitHub 不同 |
| Slack / 钉钉 / 企业微信 | ❌ | 需新增 IM Source |

**何时停**：如果操作员要接的不是 GitHub、GitCode 或 Feishu，停下，告诉对方需要开发工作；不要用已有 Source 的卡片冒充。

### 12.2 IM 插槽 `<IM>`

- CLI wrapper：`<REPO_DIR>/.local/bin/<im>-bot`，导出独立配置目录，只允许 bot 身份；命令必须可机器解析。
- 需要的能力：接收事件、读会话/线程、读成员、发送/回复（幂等 key）、解析消息与会话 id、可选图片读取。
- Source 接入点（按 [008 扩展手册](008-cookbook.md)）：`src/sources/<im>.ts`、`-trigger.ts`、`-channel.ts`、`-read.ts`；实现 `SourceKind` 的 `schema/fields/health/scope/channel/threadContext/policy/environment`；在 `cordis.patch.yml` 以 disabled 插入；`tsdown` entry；`package.json` exports；`SETUP_FIELDS`；skill；测试与 007 表。
- 配置/策略：`source:<im>`、`policy.sources.<im>`、环境变量 `DSH_SUPERAGENT_<IM>_*`。

### 12.3 代码托管插槽 `<HOST>`

- CLI wrapper：`<REPO_DIR>/.local/bin/<host>-agent`，只含 agent 凭据；需要通知读取、Issue/MR/评论/CI 读取、评论、push、开/合 PR/MR、取 ref。
- 仓库标识由 Source 自己的 schema 定义（GitHub `owner/name`，GitLab `namespace/project`，GitCode 同理），不要塞进核心。
- 核心里的 GitHub 耦合点（新增平台逐项处理）：`src/app/resources.ts`、`cards.ts`、`links.ts`、`notices.ts` 的 PR 结束通知、Executor 的 PR 绑定、`SETUP_FIELDS`、内置 skills，以及 [007 架构](007-architecture.md) 的 “Source-specific dependencies”。
- 能力差异：GitHub PR vs GitLab MR、CI 模型、review thread、跨平台 issue 链接。

### 12.4 新增 IM 的落地清单（示例契约）

不是配置项；按 [008 扩展手册](008-cookbook.md) 写一个 Source kind。建议 CLI 至少提供：

```text
<im>-bot pull --after <cursor> --json
  # {"me":"<bot id>","items":[{"id","conversation","thread?","sender":{"id","bot"},"mentions_me","text","at","url?"}],"next":<cursor>}
<im>-bot reply --conversation <id> --to <message id> --key <idempotency key> --text <text>
  # 成功退出 0；会话永久不可用时 stderr 输出 {"error":{"code":410,...}}
<im>-bot thread --conversation <id> --root <message id> --json [--after <cursor>]
  # {"items":[...],"next":"<cursor>"}；最后一页没有 next
<im>-bot members --conversation <id> --json
  # {"users":[{"id","name"}],"next?":"<cursor>"}
```

实现步骤：

1. 映射：Trigger=一条消息；Thread=`<conversation>:<root>`；actor=发送者 id；Channel=会话+消息 id；scope=会话/私聊/其他；admission 行=每个会话。
2. wrapper：`<REPO_DIR>/.local/bin/<im>-bot`，私有配置目录，bot-only；不要复用操作员的用户登录。
3. Source：`schema` 至少含 `cli`、`chats`、`directMessages`、`otherChats`；`fields` 生成面板表单；`health` 声明自己的条目。
4. Policy：`allowed`（`<im>` 自己的用户 id）、`bots`、可选 `syncChat`；准入表按会话/私聊配置。
5. 回复：用 `--key` 做幂等；会话被删/撤回返回 `gone`；其他失败抛出重试。
6. Thread context：分页读历史/根消息/父消息；图片可选。
7. 环境变量：`DSH_SUPERAGENT_<IM>_*`，在 `environment.variables` 声明，prepare/worker 可读。
8. Setup：把账号字段加入 `SETUP_FIELDS`，启动时探测 bot 身份/权限；失败只禁用该 Source。
9. 入口：`tsdown` entry、`package.json` exports、bundle `cordis.patch.yml` 的 disabled insert；profile 里启用。
10. 测试与文档：translation/scope/channel/policy/threadContext/health；更新 [007 架构](007-architecture.md) 的模块/测试表；加 `skills/dsh-superagent-<im>/SKILL.md`。

依赖能力：事件接收、历史/线程读、成员读、发送/回复（幂等）、消息与会话 id 解析；图片读取可选。权限范围由平台决定，必须在 doc/README 里写明。

### 12.5 新增代码托管的落地清单（示例契约）

同样不是配置项。以 GitLab 为例，CLI wrapper 至少提供：

```text
<host>-agent api user --jq .login
<host>-agent api repos/<namespace>/<project> --jq '{name, push}'
<host>-agent notifications --json                 # 或等价的通知/事件接口
<host>-agent api <issues|merge_requests> ...      # 读 Issue/MR/评论/review thread
<host>-agent api <pipeline|ci> ...                # 读 CI
<host>-agent git push ...                         # 推分支
<host>-agent mr create / mr merge ...             # 开/合 MR
```

实现步骤：

1. 映射：Trigger=Issue/MR/评论/CI 事件；Thread=Issue 或 MR；actor=账号 id；Channel=评论/review thread；scope=issues/MRs/comments/CI。
2. 仓库标识用 Source 自己的 schema（GitLab `namespace/project`，GitCode 同理），不要改核心的 `owner/name` 假设。
3. Source：`schema` 含 `repository`、`cli`、观察开关（新 Issue/MR/评论/CI）；`channel` 负责评论与 review 回复；`threadContext` 读讨论。
4. PR/MR 绑定：`bindThread`/`threadClosed`、`claimPull` 等价逻辑；Ticket 结束时按 MR 合并/关闭收口。
5. CI：GitLab pipeline/job 状态与 GitHub checks 不同，单独映射；失败/恢复是否成为候选由 admission 决定。
6. Setup：`SETUP_FIELDS` 加 `<host>` 的账号字段；检查 token 能读仓库、能 push、能评论。
7. 环境变量：`DSH_SUPERAGENT_<HOST>_*`；prepare 用 `<host>` 的 fetch/ref 语法。
8. 核心耦合点：按 [007 架构](007-architecture.md) 的 “Source-specific dependencies” 逐项处理（资源、卡片、链接、PR 结束通知、内置 skill）。
9. 入口/测试/文档：同 12.4 的第 9–10 步；加 `skills/dsh-superagent-<host>/SKILL.md`。
10. 配置：`source:<host>`、`policy.sources.<host>`、executor prepare、prompts 里的 PR/MR 措辞。

依赖能力：身份校验、通知/事件、Issue/MR/评论/review 读、CI 读、评论写、push、开/合 MR、取 ref。GitLab 典型 token 需要 `api` + `read_repository` + `write_repository`；GitCode 以其 CLI/API 文档为准。

### 12.6 配置与依赖矩阵

| 平台 | CLI | 必需能力/权限（示例） | 当前状态 |
| --- | --- | --- | --- |
| GitHub | `gh`（agent wrapper） | 通知、repo、issue/PR、workflow/CI、push | ✅ 已实现 |
| GitCode | `gitcode`（agent wrapper） | 通知、仓库读、Issue/MR/评论/CI、push | ✅ 已实现 |
| 飞书/Lark | `lark-cli`（bot wrapper） | 收消息事件、读写群消息、读群成员 | ✅ 已实现 |
| GitLab | `glab` 或 API wrapper | `api`、`read_repository`、`write_repository`、MR/CI | ❌ 需新增 Source |
| Slack | `slack-cli` 或 API wrapper | `channels:history`、`chat:write`、`users:read` | ❌ 需新增 IM Source |
| 钉钉/企业微信 | 其官方 CLI/API wrapper | 群消息收发、成员读、事件订阅 | ❌ 需新增 IM Source |

表中的权限只是示例；实现时必须按平台文档核对，并把实际 scope 写进 Source 的 setup 检查和 README。

### 12.7 原生 Windows 需要改什么（当前不支持）

如果必须在原生 Windows（不是 WSL2）运行服务，需要代码改动，至少：

1. `scripts/dsh-superagent` 的进程/服务管理改为 Windows（`tasklist`/`taskkill`/`Popen`，去掉 `fcntl`、`tmux`、Unix `ps`）。
2. `src/infra/environment.ts` 的 `worker-bin` shim 改为 `.cmd`/`.ps1`；`gh`/`lark-cli` 的凭据包装也要有 Windows 版本。
3. `stateDir`/`executor.directory` 的 schema 允许盘符路径；`prepare` 从 `sh` 改为 `cmd`/PowerShell。
4. git credential helper 改为 Windows 方案；测试服务脚本的 Windows 分支。

这不是文档步骤，而是一个移植项目。当前推荐路径仍是 **WSL2**。

## 附录 A：部署值占位表

> 下表只用占位符说明需要替换哪些项；不要把任何具体主机路径、用户名、仓库名、模型信息或网关地址复制进文档或仓库。

| 项 | 值 |
| --- | --- |
| OS | `<OS>` |
| DSH 版本 | `<DSH_VERSION>`（满足 `engines.dsh`） |
| superagent 运行时 | `<DSH_BIN>` |
| Node / pnpm | `<NODE_VERSION>` / `<PNPM_VERSION>` |
| profile | `superagent` |
| 端口 | `<PORT>` |
| stateDir | `<ABS_STATE_DIR>` |
| agent GitHub | `<AGENT_GITHUB_LOGIN>` |
| 仓库 | `<OWNER>/<REPO>` |
| agent CLI | `<REPO_DIR>/.local/bin/gh-agent` |
| 飞书 bot CLI | `<REPO_DIR>/.local/bin/lark-bot` |
| 允许名单 | `<ALLOWED_LOGINS>` |
| 模型 | 仅当 `web` 或 `desktop` profile 已配置模型时继承相同配置；否则不添加模型 |
| 本地 clone | `<CLONE_DIR>` |
| auto-merge | 否 |
| 启动 | 项目内 `scripts/dsh-superagent start`（无全局/用户级命令） |

## 附录 B：执行者检查清单

- [ ] 决策清单 10 项都有答案（第 11 项 Docker 按操作员确认，默认否）
- [ ] 预检全部满足，已有 profile 已识别
- [ ] `.local/bin/gh-agent` 登录并验证 push 权限
- [ ] `.local/bin/lark-bot` 配置为 strict bot（如用飞书）
- [ ] `pnpm install && pnpm build` 成功
- [ ] profile 创建/复用正确，bundle 已安装
- [ ] `cordis.patch.yml` 含 stateDir/端口，`--dump-config` 退出 0
- [ ] 模型规则符合 4.3：`web`/`desktop` 已配置则复制相同模型，否则 profile 不添加任何 model
- [ ] `source:github` 保存后 `setup` 为 `null`
- [ ] `source:feishu` 保存后 `health.feishu.state` 为 `ready`（如用飞书；`feishuProblem` null 不够）
- [ ] policy/executor/prompts 已保存并核对 revision
- [ ] `scripts/dsh-superagent status` 退出 0，`worker` 无错误
- [ ] 一条真实 GitHub mention 得到回复
- [ ] 飞书 @bot 得到响应（如用飞书）
- [ ] 记录未覆盖项（尤其是容器内无法重复的账号步骤）

## 附录 C（可选，需操作员确认）：在 Docker 中演练本手册

**先问操作员，得到明确同意后才执行。** 默认不做 Docker 验证；不要自行拉取镜像或启动容器。确认以下条件后再继续：

- 本机有可用的 Docker，允许拉取 `debian:latest`；
- 磁盘和网络足够（Node/DSH 依赖下载约数百 MB）；
- 操作员接受容器会占用资源，并理解容器内路径与宿主机隔离。

用于在一台干净主机上验证机械步骤；账号/secret 步骤需要操作员参与。

```sh
docker run -d --name dsh-superagent-dryrun \
  -e DSH_HOME=/root/.dsh \
  -v <REPO_DIR>:/src:ro \
  debian:latest sleep infinity

docker exec dsh-superagent-dryrun bash -lc '
set -e
apt-get update
apt-get install -y curl ca-certificates git tmux python3 jq procps lsof
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
corepack enable && corepack prepare pnpm@12.26.0 --activate
# 容器内需预先具备满足 engines.dsh 的 dsh；本手册不安装全局命令
cp -a /src /root/dsh-superagent
rm -rf /root/dsh-superagent/node_modules /root/dsh-superagent/lib
cd /root/dsh-superagent
pnpm install && pnpm build
dsh superagent --from-default-profile web --dump-config > /dev/null
dsh plugin --profile superagent add "link:/root/dsh-superagent"
'
```

`procps` 提供 `ps`，服务脚本需要它。`rm -rf node_modules lib` 是必要的：从宿主机复制时可能带上宿主平台的 `rolldown` 原生二进制，在 Linux 容器里会报 `Cannot find module './rolldown-binding.linux-arm64-gnu.node'`。

然后写 `$DSH_HOME/profiles/superagent/cordis.patch.yml`（第 6 节，`stateDir: /root/.dsh/state/superagent`），用项目内 `scripts/dsh-superagent start` 启动并看 `status`。预期在未配置账号时退出 3（`repositoryUnset` / `agentCliUnset`），这证明机械步骤可执行。要做端到端，操作员在容器内完成 `.local/bin/gh-agent auth login`、`lark-cli config init` 与模型凭据配置，再按第 8 节保存设置。容器内访问管理 API 用 `docker exec ... curl 127.0.0.1:<PORT>`（服务绑定 127.0.0.1，端口发布不可靠）。

## 验证记录

| 项目 | 结果 | 备注 |
| --- | --- | --- |
| 本机 macOS 实配 | 通过（旧版记录） | 曾用 0.2.1-rc.3 + 旧包装脚本完成 GitHub Source 验证；当前 0.4.0-rc.2 适配后待重新配置账号并复验。 |
| Docker `debian:latest` 机械步骤（可选） | 历史记录 | 旧版验证使用 Node 22.23.5 / DSH 0.2.1-rc.3；当前 0.4.0-rc.2 适配后未重跑。其他主机需操作员确认后才执行。 |
| Docker 端到端（GitHub/飞书登录、模型 key，可选） | 未覆盖 | 需要把 agent 的 gh token、飞书 App Secret、模型 token 注入容器；属于凭据操作，留给操作员在容器内完成，或在明确授权后补做。 |
| 临时 `DSH_HOME` | 通过（容器内） | 容器使用 `/root/.dsh`，与宿主机隔离。 |
