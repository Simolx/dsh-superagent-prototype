# GitCode Source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `gitcode` Source kind with GitHub-level capability, including a GitCode-only deployment mode and fork + cross-repository MR support.

**Architecture:** Mirror the GitHub Source as a sibling (`src/sources/gitcode*.ts`), keep the core domain unchanged, and make `Deployment` hold optional per-platform account blocks. Shared pure helpers (polling cursors, CI formatting, text matching) are reused; GitHub's paths stay behaviorally unchanged.

**Tech Stack:** TypeScript 6, Node 22/24, Cordis/DSH plugin APIs, zod 4, vitest 4, tsdown, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-10-gitcode-source-design.md`

## Global Constraints

- Source id is `gitcode`; Issue threads are `gitcode:issue:<n>`, MR threads `gitcode:mr:<n>`, CI `gitcode:ci:<branch>`.
- At least one Source must be configured; GitHub and GitCode are each optional; a GitCode-only deployment must start.
- Never change GitHub Source behavior or its stored Trigger/Thread ids.
- GitCode has no ETag/304 and no repository-wide MR comment stream; never rely on either.
- Empty `fork` means the agent may push upstream; non-empty `fork` means upstream is read-only and changes go to the fork plus a cross-repository MR.
- All new user-facing text is bilingual in `locale/en.json` and `locale/zh.json`; Source kind titles/descriptions/fields are inline `{ zh, en }`.
- Every new file under `src/` goes into the Modules table of `docs/007-architecture.md`; every new spec into its Tests table, **in the same task that creates it** (`tests/docs.spec.ts`). Task 12 only verifies the tables and adds prose.
- Every `class` in `src` gets a JSDoc block (`tests/class-docs.spec.ts`).
- Imports use explicit `.ts`/`.tsx` extensions; no semicolons; single quotes; tests import `describe`/`it`/`expect` from `vitest`.
- Every commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- `pnpm check` must pass at the end of every task.

## Review Focus

These are the five ways this feature is most likely to hurt a user; each has a test in the owning task.

1. **GitCode-only startup** — a profile with no GitHub block must become ready, not throw from setup or environment checks. (Task 2 and Task 3)
2. **Issue #1 vs MR #1** — both numbers can exist at once; a trigger or reply must never cross from one to the other. (Task 5 and Task 8)
3. **Notification replay** — `since` overlap plus the same comment arriving through both notifications and a repository stream must produce one Trigger, not two Tickets. (Task 9)
4. **Fork MR ownership** — a PR whose `head.repo` is the fork must bind to the ticket, and an unrelated fork PR must not. (Task 8)
5. **Inline comment without a path** — reading context for a `diff_comment` must not crash or invent a file path. (Task 6)

---

### Task 1: Extract GitHub into an optional Deployment block

**Files:**
- Modify: `src/deployment.ts`
- Modify: `src/setup.ts`
- Modify: `src/infra/commands.ts`
- Modify: `src/infra/environment.ts`
- Modify: `src/sources/github.ts`
- Modify: `src/sources/github-pull.ts`
- Modify: `src/app/runtime.ts`
- Modify: `src/app/http.ts`
- Modify: `src/client/deployment.tsx`
- Test: `tests/deployment.spec.ts`, `tests/fixtures/deployment.ts`
- Test: `tests/environment.spec.ts`, `tests/http.spec.ts`

**Interfaces:**
- Consumes: existing `GithubAccountsSchema`, `resolveDeployment`, `Machine`.
- Produces:
  ```ts
  export interface GithubDeployment { repository: string; cli: string; login: string; noreply: string }
  export interface GitcodeDeployment { repository: string; fork: string; cli: string; login: string; noreply: string }
  export interface Deployment extends Machine { github?: GithubDeployment; gitcode?: GitcodeDeployment; feishu?: FeishuBot }
  export async function resolveGithub(machine: Machine, github: unknown, probe: Probe, path?: string): Promise<GithubDeployment>
  export const resolveDeployment = resolveGithub
  ```
  `Deployment.repository` is removed. `Commands.repository` becomes `this.deployment.github?.repository ?? ''`, and `Commands.api` throws `No GitHub Source is configured` when absent.

- [ ] **Step 1: Update the deployment fixture and write the failing expectation**

```ts
// tests/fixtures/deployment.ts
export const testDeployment = (overrides: Partial<Deployment> = {}): Deployment => ({
  ...testMachine(),
  github: { repository: 'acme/widgets', cli: '/bin/false', login: 'agent-bot', noreply: '7+agent-bot@users.noreply.github.com' },
  feishu: { ... },
  ...overrides,
})
```

Add to `tests/deployment.spec.ts`:

```ts
it('returns the GitHub block without a top-level repository', async () => {
  const resolved = await resolveGithub(machine(), { repository: 'acme/widgets', cli: join(dir, 'bin', 'gh') }, probe, path)
  expect(resolved).toEqual({ repository: 'acme/widgets', cli: join(dir, 'bin', 'gh'), login: 'Agent-Bot', noreply: '7+Agent-Bot@users.noreply.github.com' })
  expect(testDeployment()).not.toHaveProperty('repository')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test tests/deployment.spec.ts`
Expected: FAIL — `resolveGithub` is not exported / `repository` is required on the fixture.

- [ ] **Step 3: Refactor `src/deployment.ts`**

Split `resolveDeployment` into `resolveGithub` returning `GithubDeployment`, and keep `export const resolveDeployment = resolveGithub` temporarily so call sites compile. Change `Deployment` to hold `github?`, remove `repository`. Keep `machineOf`, `executable`, `workerProbe`, `FeishuBot` unchanged.

- [ ] **Step 4: Update every consumer of `deployment.repository`**

Replace with `deployment.github?.repository ?? ''` in `src/infra/commands.ts`, `src/app/runtime.ts`, `src/app/http.ts`, `src/sources/github.ts`, `src/sources/github-pull.ts`, `src/client/deployment.tsx`. In `Commands.api`/`gh`, throw when `deployment.github` is undefined. In `Runtime.links()` pass `{ github: resolved.github, feishu: resolved.feishu }`.

- [ ] **Step 5: Update the remaining fixtures and assertions**

`tests/fixtures/host.ts` and every test constructing a `Deployment` move `repository` into `github.repository`. Update `tests/environment.spec.ts` and `tests/http.spec.ts` expectations that read the top-level field.

- [ ] **Step 6: Run the full check**

Run: `pnpm check`
Expected: PASS. If failures are only fixture shapes, fix them in the same task.

- [ ] **Step 7: Commit**

```bash
git add src/deployment.ts src/setup.ts src/infra/commands.ts src/infra/environment.ts src/sources/github.ts src/sources/github-pull.ts src/app/runtime.ts src/app/http.ts src/client/deployment.tsx tests
git commit -m "refactor: make the GitHub deployment block optional"
```

---

### Task 2: Resolve GitCode and start without GitHub

**Files:**
- Modify: `src/deployment.ts`
- Modify: `src/setup.ts`
- Modify: `src/app/setup.ts`
- Modify: `src/app/runtime.ts`
- Modify: `src/sources/host.ts`
- Test: `tests/deployment.spec.ts`, `tests/fixtures/deployment.ts`
- Test: `tests/runtime.spec.ts`

**Interfaces:**
- Consumes: `Deployment` from Task 1, `SetupError`, `Probe`.
- Produces:
  ```ts
  export const GitcodeAccountsSchema: z.ZodType<{ repository: string; fork: string; cli: string }>
  export async function resolveGitcode(machine: Machine, gitcode: unknown, probe: Probe, path?: string): Promise<GitcodeDeployment>
  export class Setup {
    githubProblem?: SetupProblem
    gitcodeProblem?: SetupProblem
    sourceProblem(kind: 'github' | 'gitcode' | 'feishu'): SetupProblem | undefined
  }
  ```

- [ ] **Step 1: Write the failing GitCode resolver test**

```ts
const gitcode = (file: string, login: string): string => program(file, `case "$*" in
  "api user") echo '{"login":"${login}","id":"u1","email":"u1.${login}@noreply.gitcode.com"}' ;;
  "api repos/acme/widgets"*) echo '{"full_name":"acme/widgets","default_branch":"main"}' ;;
  "api repos/${login}/widgets"*) echo '{"full_name":"${login}/widgets","default_branch":"main"}' ;;
  *) exit 1 ;;
esac`)

it('resolves the GitCode account, upstream, and fork', async () => {
  const cli = gitcode(join(dir, 'bin', 'gitcode'), 'agent')
  await expect(resolveGitcode(machine(), { repository: 'acme/widgets', fork: 'agent/widgets', cli }, probe, path))
    .resolves.toEqual({ repository: 'acme/widgets', fork: 'agent/widgets', cli, login: 'agent', noreply: 'u1.agent@noreply.gitcode.com' })
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm test tests/deployment.spec.ts`
Expected: FAIL — `resolveGitcode` is not exported.

- [ ] **Step 3: Implement `resolveGitcode` and optional setup**

Add `GitcodeAccountsSchema` (`repository` regex `owner/name`, `fork` same or empty, `cli` string). Add `'gitcode'` to `SetupPlace` and the GitCode codes listed in the spec (`gitcodeRepositoryUnset`, `gitcodeCliUnset`, `gitcodeCliMissing`, `gitcodeCliSignedOut`, `gitcodeCliNoAccount`, `gitcodeRepositoryUnreadable`, `gitcodeForkUnreadable`, `gitcodeForkNotAgent`, `noSourceConfigured`).

In `Setup.resolve`: resolve GitHub only when `sources.github.config.repository` is set; resolve GitCode only when `sources.gitcode.config.repository` is set. Record each `SetupError` in its own problem field and continue; return a `Deployment` if at least one resolves, otherwise `false`. `Setup.deployment` returns the resolved object; `configured()` is true when at least one source resolved.

In `Runtime`, `sourceDeps.problem` becomes `kind => setup.sourceProblem(kind)`; `paused()` uses `setup.configured()`; `initialize()` starts passes when `configured()`.

- [ ] **Step 4: Write the GitCode-only runtime test**

In `tests/runtime.spec.ts`, add a fixture variant with `github: undefined` and a configured `gitcode` Source. Assert:

```ts
it('starts a deployment with only a GitCode Source', async () => {
  const host = await startHost({ github: undefined, gitcode: { repository: 'acme/widgets', fork: '', cli: fakeGitcode } })
  expect(host.runtime.configured()).toBe(true)
  expect(host.runtime.setupProblem).toBeUndefined()
  expect(Object.values(host.runtime.health).some(entry => entry.state === 'ready')).toBe(true)
  await host.stop()
})
```

- [ ] **Step 5: Run the deployment and runtime tests**

Run: `pnpm test tests/deployment.spec.ts tests/runtime.spec.ts`
Expected: PASS.

- [ ] **Step 6: Run the full check and commit**

Run: `pnpm check`

```bash
git add src/deployment.ts src/setup.ts src/app/setup.ts src/app/runtime.ts src/sources/host.ts tests
git commit -m "feat: resolve GitCode and allow GitHub-free deployments"
```

---

### Task 3: Worker environment for one or both platforms

**Files:**
- Modify: `src/infra/environment.ts`
- Test: `tests/environment.spec.ts`

**Interfaces:**
- Consumes: `Deployment.github?`, `Deployment.gitcode?`.
- Produces:
  ```ts
  export const WORKER_COMMANDS: readonly string[] // ['gh', 'gitcode', 'git', 'lark-cli']
  export async function writeEnvironment(deployment: Pick<Deployment, 'stateDir' | 'github' | 'gitcode' | 'feishu'>, blocked: readonly string[]): Promise<void>
  export async function verifyEnvironment(deployment: Pick<Deployment, 'github' | 'gitcode' | 'stateDir'>, subprocess: SubprocessRuntime, signal: AbortSignal): Promise<void>
  ```

- [ ] **Step 1: Write the failing test**

```ts
it('writes only the GitCode shim and credential helper when GitHub is absent', async () => {
  const deployment = testDeployment({ github: undefined, gitcode: { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/false', login: 'agent', noreply: 'u1@noreply.gitcode.com' } })
  await writeEnvironment(deployment, [])
  const dir = join(deployment.stateDir, 'worker-bin')
  expect(existsSync(join(dir, 'gitcode'))).toBe(true)
  expect(existsSync(join(dir, 'gh'))).toBe(false)
  const config = readFileSync(join(deployment.stateDir, 'worker-gitconfig'), 'utf8')
  expect(config).toContain('[credential "https://gitcode.com"]')
  expect(config).not.toContain('[credential "https://github.com"]')
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm test tests/environment.spec.ts`
Expected: FAIL — `gitcode` shim is missing.

- [ ] **Step 3: Implement conditional shims and verification**

In `writeEnvironment`, shim `gh` only with `deployment.github`, `gitcode` only with `deployment.gitcode`, writing `[credential "https://github.com"]` / `"[credential \"https://gitcode.com\"]"` sections only for configured platforms. Add `gitcode` to `WORKER_COMMANDS`. In `agentVariables`, strip `GC_TOKEN`, `GITCODE_TOKEN`, `GITCODE_CONFIG_DIR`.

In `verifyEnvironment`, check each configured platform's helper; if a helper is missing, throw `SetupError('gitTooOld')` as today.

- [ ] **Step 4: Add the combined-platform test**

```ts
it('writes both shims when both platforms are configured', async () => {
  await writeEnvironment(testDeployment(), [])
  expect(existsSync(join(testDeployment().stateDir, 'worker-bin', 'gh'))).toBe(true)
  expect(existsSync(join(testDeployment().stateDir, 'worker-bin', 'gitcode'))).toBe(true)
})
```

- [ ] **Step 5: Run the test and the full check**

Run: `pnpm test tests/environment.spec.ts && pnpm check`

- [ ] **Step 6: Commit**

```bash
git add src/infra/environment.ts tests/environment.spec.ts
git commit -m "feat: prepare worker shims for GitCode or GitHub"
```

---

### Task 4: GitCode CLI transport

**Files:**
- Modify: `src/infra/commands.ts`
- Test: `tests/commands.spec.ts`

**Interfaces:**
- Consumes: `Deployment.gitcode`, `CliError`, `Tally`.
- Produces:
  ```ts
  class Commands {
    async gitcode<T>(args: string[]): Promise<T>
    async gitcodeApi<T>(schema: z.ZodType<T>, path: string, ...flags: string[]): Promise<T>
    async gitcodeApi(path: string, ...flags: string[]): Promise<string>
  }
  ```

- [ ] **Step 1: Write the failing tests**

```ts
const gitcodeDeployment = testDeployment({ gitcode: { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/true', login: 'agent', noreply: 'u@noreply.gitcode.com' } })
const commands = new Commands(() => gitcodeDeployment, {}, new AbortController().signal)
it('runs gitcode api against the configured upstream and fork only', async () => {
  await expect(commands.gitcodeApi(z.looseObject({ ok: z.boolean() }), 'repos/acme/widgets/issues/1')).resolves.toEqual({ ok: true })
  await expect(commands.gitcodeApi(z.looseObject({ ok: z.boolean() }), 'repos/agent/widgets/pulls/1')).resolves.toEqual({ ok: true })
  await expect(commands.gitcodeApi('repos/other/repo')).rejects.toThrow('restricted to the configured repositories')
})
it('allows notifications and user, and rejects absolute paths', async () => {
  await expect(commands.gitcodeApi('notifications?all=true')).resolves.toBeTruthy()
  await expect(commands.gitcodeApi('/repos/acme/widgets')).rejects.toThrow('restricted')
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm test tests/commands.spec.ts -t gitcode`
Expected: FAIL — method missing.

- [ ] **Step 3: Implement the methods**

Reuse `run` with the GitCode CLI. Append `--no-interactive` and `--no-update-check` to GitCode calls. `gitcodeApi` validates the raw path (reject leading `/`, schemes, `..`) and then requires either `repos/<upstream>/`, `repos/<fork>/`, `user`, or `notifications`. Throw `GitCode calls are restricted to the configured repositories` otherwise. Parse JSON like `gh`.

- [ ] **Step 4: Run the tests**

Run: `pnpm test tests/commands.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/infra/commands.ts tests/commands.spec.ts
git commit -m "feat: add GitCode CLI transport"
```

---

### Task 5: GitCode Trigger normalization

**Files:**
- Create: `src/sources/gitcode-trigger.ts`
- Test: `tests/gitcode-trigger.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export const SOURCE = 'gitcode'
  export type GitcodeKind = 'issue' | 'mr'
  export const threadId = (kind: GitcodeKind, number: number): string // 'issue:12' | 'mr:12'
  export const gitcodeChannel = (kind: GitcodeKind, number: number, url?: string, discussion?: string): ChannelRef
  export const gitcodePage = (repository: string, kind: GitcodeKind, number: number): string
  export function gitcodeAddress(url: string, repository: string): { kind: GitcodeKind; number: number; discussion?: string; comment?: number } | undefined
  export function mentions(text: string, login: string): boolean
  export function commentTrigger(comment: GitcodeComment, ref: { kind: GitcodeKind; number: number; url?: string; prAuthor?: string }, style: 'conversation' | 'inline', agent: string): Trigger
  export function issueTrigger(issue: GitcodeIssue, agent: string): Trigger
  export function mrTrigger(mr: GitcodeIssue, agent: string): Trigger
  export function branchCiTrigger(branch: string, sha: string, revision: number, summary: string, url: string): Trigger
  export function ciTrigger(mr: { number: number; html_url: string; user: { login: string } }, revision: number, summary: string): Trigger
  ```

- [ ] **Step 1: Write the failing mapping tests**

```ts
it('keeps Issue and MR threads apart for the same number', () => {
  const issue = issueTrigger({ number: '1', title: 'I', body: '', state: 'open', html_url: 'https://gitcode.com/acme/widgets/issues/1', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00+08:00' }, 'agent')
  const mr = mrTrigger({ number: '1', title: 'M', body: '', state: 'open', html_url: 'https://gitcode.com/acme/widgets/merge_requests/1', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00+08:00' }, 'agent')
  expect(issue.threads[0]).toEqual({ source: 'gitcode', id: 'issue:1' })
  expect(mr.threads[0]).toEqual({ source: 'gitcode', id: 'mr:1' })
  expect(issue.id).not.toBe(mr.id)
})
it('recognizes a rendered mention link', () => {
  expect(mentions('[@agent-bot](https://gitcode.com/agent-bot) hello', 'agent-bot')).toBe(true)
  expect(mentions('@agent-bot hello', 'agent-bot')).toBe(true)
  expect(mentions('@agent-bot2 hello', 'agent-bot')).toBe(false)
})
it('does not put updated_at into an Issue body trigger id', () => {
  const base = { number: '7', title: 'T', body: '', state: 'open', html_url: 'https://gitcode.com/a/b/issues/7', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00+08:00' }
  expect(issueTrigger({ ...base, updated_at: '2026-12-10T01:00:00+08:00' }, 'agent').id).toBe(issueTrigger(base, 'agent').id)
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/gitcode-trigger.spec.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement the module**

Use `key` from `../core/index.ts`, `escapeRegExp`/`sameName` from `../infra/text.ts`, and `ChannelRef`/`Trigger` types. Trigger ids: `key('gitcode-issue', number)`, `key('gitcode-mr', number)`, `key('gitcode-comment', `${kind}:${number}`, String(id), updated_at ?? created_at ?? '')`. Set `addressed: 'mention'` only for mentions. Inline text is `L<start>-<end>\n\n<body>`; omit a path because GitCode provides none. Normalize timestamps with `new Date(value).toISOString()`.

- [ ] **Step 4: Add URL parsing tests**

```ts
it('parses issue, MR, and discussion URLs', () => {
  expect(gitcodeAddress('https://gitcode.com/acme/widgets/issues/3', 'acme/widgets')).toEqual({ kind: 'issue', number: 3 })
  expect(gitcodeAddress('https://gitcode.com/acme/widgets/merge_requests/4?did=abc&tid=9', 'acme/widgets')).toEqual({ kind: 'mr', number: 4, discussion: 'abc', comment: 9 })
  expect(gitcodeAddress('https://gitcode.com/other/repo/issues/3', 'acme/widgets')).toBeUndefined()
})
```

- [ ] **Step 5: Run the test and full check**

Run: `pnpm test tests/gitcode-trigger.spec.ts && pnpm check`

- [ ] **Step 6: Commit**

```bash
git add src/sources/gitcode-trigger.ts tests/gitcode-trigger.spec.ts
git commit -m "feat: normalize GitCode events into triggers"
```

---

### Task 6: GitCode readers and thread context

**Files:**
- Create: `src/sources/gitcode-read.ts`
- Test: `tests/gitcode-read.spec.ts`

**Interfaces:**
- Consumes: `Commands.gitcodeApi`, `ContextMessage`, `ThreadContext`, `CiSnapshot`, `ciCounts`/`ciSummary`/`ciFailures` from `github-read.ts`.
- Produces:
  ```ts
  export async function readGitcode(commands: Commands, resource: string): Promise<unknown>
  export async function readRepositoryPath(commands: Commands, path: string, kind: 'file' | 'directory'): Promise<string>
  export async function pullChecks(commands: Commands, head: string): Promise<CiSnapshot>
  export const gitcodeThreadContext: ThreadContext<unknown>
  ```

- [ ] **Step 1: Write the failing conversation test**

```ts
it('reads an Issue page with its body first', async () => {
  const commands = fakeCommands({
    'repos/acme/widgets/issues/3': { number: '3', title: 'Bug', body: 'body', state: 'open', html_url: '...', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z' },
    'repos/acme/widgets/issues/3/comments?per_page=100&page=1': [{ id: 9, body: 'reply', user: { login: 'bob' }, created_at: '2026-12-10T00:01:00Z', updated_at: '...' }],
  })
  const page = await gitcodeThreadContext.read(commands, triggerOf('issue', 3), 'thread', undefined) as { messages: ContextMessage[] }
  expect(page.messages.map(m => m.text)).toEqual(['Bug\n\nbody', 'reply'])
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/gitcode-read.spec.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `readGitcode` and `gitcodeThreadContext`**

Resources: `gitcode/issues/<n>`, `gitcode/mrs/<n>`, each with optional `/comments/<page>` and `/checks`; `gitcode/mrs/<n>/thread/<discussion-id>`; `gitcode/commits/<sha>/checks`. For inline threads, filter `/pulls/{n}/comments` by `discussion_id`, order by `created_at`, and mark the first as root. Convert `diff_position.start_new_line` to `line`; do not set `path`.

- [ ] **Step 4: Write the inline-without-path test**

```ts
it('reads an inline discussion using only line numbers', async () => {
  const page = await gitcodeThreadContext.read(commands, inlineTrigger('disc', 1), 'thread', undefined) as { messages: ContextMessage[] }
  expect(page.messages[0]).toMatchObject({ text: 'L1-L1\n\ninline probe' })
  expect(page.messages[0].path).toBeUndefined()
})
```

- [ ] **Step 5: Implement repository and CI reads**

`readRepositoryPath` uses `gitcode repo contents view <path> --ref <default>` and `gitcode repo contents list <path> --ref <default>`; reject hidden paths and `node_modules` as GitHub does. `pullChecks` runs `gitcode actions run list -R <repo> --commit <sha> --json --paginate` and maps the newest run to `{ name, status, conclusion }`; reuse `ciCounts`/`ciSummary`/`ciFailures`.

- [ ] **Step 6: Run tests and full check**

Run: `pnpm test tests/gitcode-read.spec.ts && pnpm check`

- [ ] **Step 7: Commit**

```bash
git add src/sources/gitcode-read.ts tests/gitcode-read.spec.ts
git commit -m "feat: read GitCode threads, files, and CI"
```

---

### Task 7: GitCode channel

**Files:**
- Create: `src/sources/gitcode-channel.ts`
- Test: `tests/gitcode-channel.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function sendGitcode(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'>
  export function gitcodeLink(address: Record<string, string>, links: ChannelLinks): ChannelLink
  ```

- [ ] **Step 1: Write the failing send tests**

```ts
it('replies to an issue comment with a deduplication marker', async () => {
  await sendGitcode(host, message({ kind: 'issue', number: '3' }, 'hello'))
  expect(host.commands.gitcodeApi).toHaveBeenCalledWith(expect.anything(), 'repos/acme/widgets/issues/3/comments', '--method', 'POST', '-f', expect.stringContaining('dsh-superagent:m1'))
})
it('replies inside an inline discussion', async () => {
  await sendGitcode(host, message({ kind: 'mr', number: '4', discussion: 'disc' }, 'hello'))
  expect(host.commands.gitcode).toHaveBeenCalledWith(['pr', 'reply', '4', '--discussion', 'disc', '--body', expect.stringContaining('hello')])
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/gitcode-channel.spec.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement idempotent sends**

Before sending, list existing comments (`issues/{n}/comments` or `pulls/{n}/comments`) and return `'sent'` when one from `deployment.gitcode.login` contains `<!-- dsh-superagent:<id> -->`. Treat `CliError` 404/410 as `'gone'`; 403 is not `gone` (permission loss is retryable/human). The marker goes in the body for all three send paths.

- [ ] **Step 4: Implement `gitcodeLink`**

Use `links.gitcode?.repository` and the address `kind`; URL `https://gitcode.com/<repo>/{issues|merge_requests}/<n>`, label `GitCode Issue #n` / `GitCode MR #n`, and `Review discussion on GitCode MR #n` when `discussion` is present.

- [ ] **Step 5: Run tests and commit**

Run: `pnpm test tests/gitcode-channel.spec.ts && pnpm check`

```bash
git add src/sources/gitcode-channel.ts tests/gitcode-channel.spec.ts
git commit -m "feat: reply to GitCode issues and MR discussions"
```

---

### Task 8: GitCode pull rules

**Files:**
- Create: `src/sources/gitcode-pull.ts`
- Test: `tests/gitcode-pull.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Pull { number: number; state: string; html_url: string; user: { login: string }; head: { ref: string; sha: string; repo?: { full_name: string } | null }; merged?: boolean; merged_at?: string | null; closed_at?: string | null }
  export async function readPull(ctx: SourceContext, number: number, signal?: AbortSignal): Promise<Pull>
  export const pullsOf = (ticket: Pick<Ticket, 'follows'>, open = false): number[]
  export const pullOf = (ticket: Pick<Ticket, 'follows'>): number | undefined
  export function agentPull(pr: Pull, deployment: Pick<Deployment, 'gitcode' | 'repository'>): boolean
  export function claimPull(ctx: SourceContext, ticketId: string, pr: Pull): string | undefined
  export async function observePull(ctx: SourceContext, pr: Pull): Promise<boolean>
  export function pullEndNotices(ticket: Ticket, request: string, repository: string): OutboundMessage[]
  ```

- [ ] **Step 1: Write the failing fork-ownership test**

```ts
it('accepts an MR whose head repo is the configured fork and rejects another fork', () => {
  const deployment = testDeployment({ gitcode: { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/false', login: 'agent', noreply: 'x' } })
  expect(agentPull(pull({ login: 'agent', repo: 'agent/widgets' }), deployment)).toBe(true)
  expect(agentPull(pull({ login: 'agent', repo: 'intruder/widgets' }), deployment)).toBe(false)
  expect(agentPull(pull({ login: 'someone', repo: 'acme/widgets' }), deployment)).toBe(false)
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/gitcode-pull.spec.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement the pull module**

Mirror `github-pull.ts`. Parse thread ids `mr:<n>`; bind with `{ source: 'gitcode', id: 'mr:<n>' }`. `claimPull` requires either the origin trigger (`source === 'gitcode' && meta.number === n && meta.isPr === true`) or `agentPull && ticketBranch`. `observePull` calls `threadClosed` with `'merged' | 'closed'` and updates the thread fact. `pullEndNotices` links to `gitcodePage` and skips `gitcode` channels, like GitHub skips GitHub ones.

- [ ] **Step 4: Add the merge/close test**

```ts
it('reports a merged MR once to the following ticket', async () => {
  const ctx = fakeSourceContext({ ticket: followingTicket(4) })
  expect(await observePull(ctx, pull({ number: 4, state: 'closed', merged: true }))).toBe(true)
  expect(ctx.tickets.threadClosed).toHaveBeenCalledWith({ source: 'gitcode', id: 'mr:4' }, 'merged', expect.any(String))
})
```

- [ ] **Step 5: Run tests and commit**

Run: `pnpm test tests/gitcode-pull.spec.ts && pnpm check`

```bash
git add src/sources/gitcode-pull.ts tests/gitcode-pull.spec.ts
git commit -m "feat: bind and follow GitCode merge requests"
```

---

### Task 9: GitCode Source kind and polling loop

**Files:**
- Create: `src/sources/gitcode.ts`
- Modify: `src/kv.ts`
- Test: `tests/gitcode-source.spec.ts`

**Interfaces:**
- Consumes: Task 5–8 modules, `SourceKind`, `SourceContext`, `poll.ts`.
- Produces:
  ```ts
  export const gitcodeKind: SourceKind<GitcodeConfig>
  export async function pollRound(ctx: SourceContext, signal?: AbortSignal): Promise<number>
  export const name = 'dsh-superagent-gitcode'
  export function apply(ctx: Context): void
  ```

- [ ] **Step 1: Write the failing notification test**

Extend the fixture in `tests/fixtures/host.ts` with a `gitcode` Source block and a mocked `commands.gitcodeApi` that returns the notification, Issue, MR, and comment payloads by endpoint. Then add:

```ts
it('turns one mention notification into one trigger, ignoring the agent itself', async () => {
  const ctx = fakeSourceContext({
    notifications: [
      { id: 'n1', type: 'mention', html_url: 'https://gitcode.com/acme/widgets/merge_requests/4?did=disc&tid=2088', actor: { login: 'alice' }, repository: { full_name: 'acme/widgets' }, created_at: '2026-12-10T00:00:00Z' },
      { id: 'n2', type: 'mention', html_url: 'https://gitcode.com/acme/widgets/issues/1?did=disc2&tid=2089', actor: { login: 'agent' }, repository: { full_name: 'acme/widgets' }, created_at: '2026-12-10T00:01:00Z' },
    ],
    issueComments: { 1: [{ id: 2089, body: '@agent hi', user: { login: 'agent' }, created_at: '...', updated_at: '...' }] },
    mrComments: { 4: [{ id: 2088, body: '[@alice](...) @agent please', user: { login: 'alice' }, created_at: '...', updated_at: '...', discussion_id: 'disc' }] },
  })
  await pollRound(ctx)
  expect(ctx.receive).toHaveBeenCalledTimes(1)
  expect(ctx.receive.mock.calls[0][0]).toMatchObject({ source: 'gitcode', threads: [{ source: 'gitcode', id: 'mr:4' }], addressed: 'mention' })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/gitcode-source.spec.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement the kind, config, policy, environment**

Config: `repository`, `fork`, `cli`, `pollSeconds` (60–3600, default 60), `failuresBeforeError` (1–20), `observeIssues`, `observePulls`, `observeComments`, `observeCi`. Fields mirror GitHub. Policy rows: `issues`, `pulls`, `comments`, `ci`. Environment variables: `DSH_SUPERAGENT_GITCODE_REPOSITORY`, `_FORK`, `_ACCOUNT`, `_COMMIT_EMAIL`, `_NUMBER`, `_PR_HEAD`, `_PR_SHA`. `find` returns both `gitcode:issue:<n>` and `gitcode:mr:<n>` for bare numbers.

- [ ] **Step 4: Implement polling**

`pollRound` order: notifications, Issue stream, Issue comment stream, MR stream, MR comments (pending queue), ticket MRs, subscribed threads. Add `KV.gitcode` with `since`, `stream(stream)`, `prComments`, `branchCi`, `ci(number)`. Notifications use `since` plus 5 seconds; parse `html_url` and fetch the named comment; skip the agent's own actor. MR comment queue: read up to 20 MRs from `pending ∪ updated this round`; advance `since` only past processed MRs. CI uses `pullChecks`.

- [ ] **Step 5: Add the duplicate-suppression test**

```ts
it('does not create a second trigger when the same comment arrives through a stream', async () => {
  await pollRound(ctx) // notification path
  await pollRound(ctx) // stream path includes the same comment
  const ids = ctx.receive.mock.calls.map(([trigger]) => trigger.id)
  expect(new Set(ids).size).toBe(ids.length)
})
```

- [ ] **Step 6: Register the plugin**

```ts
export const name = 'dsh-superagent-gitcode'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(gitcodeKind), 'gitcode: source kind')
  ctx.effect(() => { const source = sourceContext(ctx.orchestrator, gitcodeKind); const controller = new AbortController()
    const running = watch(source, controller.signal).catch(error => source.report('gitcode', { state: 'error', detail: String(error) }))
    return async () => { controller.abort(); await running } })
}
```

- [ ] **Step 7: Run tests and commit**

Run: `pnpm test tests/gitcode-source.spec.ts && pnpm check`

```bash
git add src/sources/gitcode.ts src/kv.ts tests/gitcode-source.spec.ts
git commit -m "feat: add the GitCode Source and polling loop"
```

---

### Task 10: Cross-module integration

**Files:**
- Modify: `src/app/links.ts`
- Modify: `src/app/resources.ts`
- Modify: `src/app/cards.ts`
- Modify: `src/app/tools/executor.ts`
- Modify: `src/app/assessment.ts`
- Modify: `src/app/runtime.ts`
- Modify: `src/sources/github.ts`
- Modify: `src/sources/kind.ts` (`ChannelLinks`)
- Test: `tests/runtime.spec.ts`, `tests/tools.spec.ts`, `tests/views.spec.ts`, `tests/cards.spec.ts`

**Interfaces:**
- Consumes: `gitcode-read.ts`, `gitcode-pull.ts`, `gitcode-channel.ts`.
- Produces: source-aware `readRepositoryPath`, `pullOf`, `readPull`, `claimPull`, and `gitcode/` resources.

- [ ] **Step 1: Write the failing executor test**

Extend `tests/fixtures/host.ts` with a `gitcode(id, text)` trigger factory and a GitCode Source block; `startRuntime` then boots both Sources. Add to `tests/tools.spec.ts`:

```ts
it('claims a GitCode MR for a GitCode ticket and does not call the GitHub reader', async () => {
  const { ticket } = await h.acceptedTicket(gitcode('1', '@agent do it'))
  await expect(h.runTool(workerSessionId(ticket.id), 'orchestrator_report', { state: 'ready', summary: 'done', pr_number: 4 })).resolves.toMatchObject({ reported: true })
  expect(h.commands.gitcodeApi).toHaveBeenCalledWith(expect.anything(), 'repos/acme/widgets/pulls/4', expect.anything())
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/tools.spec.ts -t GitCode`
Expected: FAIL — GitCode tools missing/wrong context.

- [ ] **Step 3: Make the seams source-aware**

- `ExecutorToolsHost` gains `gitcode?: SourceContext`; `orchestrator_report` reads `store.triggers.get(ticket.origin.triggerId)?.source` and dispatches to `readPull`/`claimPull` from the matching module. The `pr_number` description uses the matching login.
- `assessment.ts` dispatches `readRepositoryPath` by `trigger.source`.
- `cards.ts` uses `pullOf` from both modules and picks the first non-empty.
- `resources.ts` adds `gitcode/` and `RESOURCES` entry.
- `kind.ts` `ChannelLinks` becomes `{ github?: { repository: string }; gitcode?: { repository: string; fork?: string }; feishu?: FeishuBot }`.
- `runtime.links()` passes both; `pullEndNotices` runs for the ended ticket's own platform; `http.ts` accounts include both.
- `github.ts` environment values return empty GitHub repository/account/number for a `gitcode` trigger.

- [ ] **Step 4: Add the resource test**

```ts
it('lists gitcode resources for a GitCode ticket', () => {
  expect(readResource(host, 'gitcode/mrs/4', 0, 4000, ticketId)).resolves.toContain('messages')
})
```

- [ ] **Step 5: Run tests and commit**

Run: `pnpm test tests/runtime.spec.ts tests/tools.spec.ts tests/views.spec.ts tests/cards.spec.ts && pnpm check`

```bash
git add src/app src/sources tests
git commit -m "feat: wire GitCode into links, resources, tools, and assessments"
```

---

### Task 11: Prompts, skills, panel, and bundle wiring

**Files:**
- Create: `skills/dsh-superagent-gitcode/SKILL.md`
- Modify: `prompts/cli.md`
- Modify: `src/app/skill-files.ts`
- Modify: `src/app/prompts.ts`
- Modify: `src/app/sessions.ts`
- Modify: `src/client/locales.ts`
- Modify: `src/client/deployment.tsx`
- Modify: `src/app/http.ts`
- Modify: `src/app/migration.ts` (test only; no schema bump)
- Modify: `cordis.patch.yml`
- Modify: `package.json`
- Modify: `tsdown.config.ts`
- Test: `tests/prompts.spec.ts`, `tests/bundle-patch.spec.ts`, `tests/locales.spec.ts`, `tests/model-surface.spec.ts`, `tests/panel-source.spec.tsx`, `tests/panel-deployment.spec.tsx`, `tests/migration.spec.ts`

**Interfaces:**
- Produces: built-in skill key `skill/gitcode`, bundled skill `gitcode`, plugin entry `dsh-superagent-gitcode`, bundle export `./gitcode-watch`.

- [ ] **Step 1: Write the failing bundle test**

```ts
it('inserts the GitCode plugin disabled by default', () => {
  const patch = readPatch()
  expect(patch.insert).toContainEqual(expect.objectContaining({ id: 'dsh-superagent-gitcode', name: 'dsh-superagent/gitcode-watch', disabled: true }))
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm test tests/bundle-patch.spec.ts`
Expected: FAIL — entry missing.

- [ ] **Step 3: Add the skill and prompt part**

Write `skills/dsh-superagent-gitcode/SKILL.md` covering: the ticket's repository/fork variables, `gitcode` commands, `GC_CONFIG_DIR`, `--no-interactive`, fork push + cross-repository MR, and "never push upstream when the fork is set". Register `skill/gitcode` in `src/app/prompts.ts` with roles `BOTH`, and load it in `skill-files.ts`. `Prompts.skills` registers `gitcode` only when `deployment.gitcode` exists; `Sessions` maps the bundled skill.

- [ ] **Step 4: Add locales and panel copy**

Add `source.gitcode`, `health.gitcode`, `problemSetupFix.gitcode`, `setup.gitcode*`, `healthCode.*` and prompt-part keys to both `locale/en.json` and `locale/zh.json`. Update `src/client/deployment.tsx` to show `github` and `gitcode` blocks from the new HTTP accounts payload; show "not configured" for an absent platform.

- [ ] **Step 4b: Prove the schema needs no migration**

Add to `tests/migration.spec.ts`:

```ts
it('parses a schema 11 settings document without rewriting it', () => {
  const before = schema11Fixture()
  expect(SettingsSchema.parse(before).sources).toEqual(before.sources)
})
```

Do not bump the schema: the new Source block is a default, and no stored record changes shape. If this test fails, stop and report it rather than writing a migration.

- [ ] **Step 5: Wire the bundle**

`cordis.patch.yml`: insert `dsh-superagent-gitcode` with `name: dsh-superagent/gitcode-watch`, `disabled: true`. `package.json`: add `"./gitcode-watch": "./lib/gitcode-watch.js"` to exports. `tsdown.config.ts`: add `'gitcode-watch': 'src/sources/gitcode.ts'`.

- [ ] **Step 6: Run the panel and bundle tests**

Run: `pnpm test tests/bundle-patch.spec.ts tests/locales.spec.ts tests/model-surface.spec.ts tests/panel-source.spec.tsx tests/panel-deployment.spec.tsx`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add skills prompts src/app src/client cordis.patch.yml package.json tsdown.config.ts locale tests
git commit -m "feat: expose the GitCode Source in prompts, panel, and bundle"
```

---

### Task 12: Documentation, integration test, and live verification

**Files:**
- Modify: `docs/007-architecture.md`
- Modify: `docs/006-deployment.md`
- Modify: `CLAUDE.md` (only if commands/architecture changed)
- Test: `tests/docs.spec.ts`, `tests/runtime.spec.ts`

- [ ] **Step 1: Verify tables and add deployment prose**

Confirm every `src/sources/gitcode*.ts` file is in the Modules table and every `tests/gitcode-*.spec.ts` in the Tests table of `docs/007-architecture.md`. Add a short GitCode section to `docs/006-deployment.md` covering `GC_CONFIG_DIR`, fork setup, and the `gitcode` CLI. If the architecture description of `Deployment` changed, update the prose in `docs/007-architecture.md`.

- [ ] **Step 2: Run the documentation test to verify failure**

Run: `pnpm test tests/docs.spec.ts`
Expected: FAIL while a file is missing from the tables.

- [ ] **Step 3: Add the end-to-end runtime test**

In `tests/runtime.spec.ts`, use the simulated host with a GitCode Source and assert: a mention notification creates a candidate; an accepted ticket starts a worker; `orchestrator_report` with a fork MR binds it; a merged MR ends the ticket and sends a notice. Keep the existing GitHub test untouched.

- [ ] **Step 4: Run the complete suite**

Run: `pnpm check`
Expected: PASS.

- [ ] **Step 5: Live verification against the probe repository**

With the probe repository and the `dieudonne-assistant` account:

1. Configure a GitCode-only profile against `dieudonne-assistant/dsh-superagent-probe`.
2. From the human account, comment `@dieudonne-assistant test` on Issue #1.
3. Confirm a Ticket appears and the reply lands on the Issue.
4. Create an inline review comment on MR #1 and confirm it is received and answered.
5. If Actions can be enabled in the web UI, push `.gitcode/workflows/probe.yml`, let it fail once, and confirm a CI trigger; otherwise record the run shape as still unverified.
6. Configure `fork: dieudonne-assistant/ascend-deployer` and confirm the worker pushes only to the fork and opens a cross-repository MR.

- [ ] **Step 6: Commit**

```bash
git add docs CLAUDE.md tests/runtime.spec.ts
git commit -m "docs: document the GitCode Source and verify it end to end"
```

---

## Self-Review

- Spec coverage: deployment optionality (Tasks 1–2), environment (3), CLI (4), triggers/threads (5), reads (6), replies (7), PR rules (8), polling/notifications/CI (9), seams (10), prompts/panel/bundle (11), docs/live (12).
- Type consistency: `GitcodeDeployment`, `Deployment.gitcode`, `threadId`, `gitcodeApi`, `agentPull`, `gitcodeThreadContext` are introduced once and consumed by name in later tasks.
- Review Focus: GitCode-only (Tasks 2–3), issue/MR numbering (5, 8), notification replay (9), fork ownership (8), inline path (6).
- Deferred to implementation: exact Actions JSON fields, non-mention notification types, `pr reply` length, rate limits, push-permission source. These are listed in the spec's section 10 and must be verified against the probe repository before the final commit.
