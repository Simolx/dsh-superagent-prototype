/** GitCode Source kind definition, notification and repository polling loops, and Cordis plugin entry. */
import type { Context } from '@deepseek-ai/cordis'
import { key, type Trigger } from '../core/index.ts'
import { GitcodeAccountsSchema, gitcodeOf } from '../deployment.ts'
import { validItems, type Tally } from '../infra/commands.ts'
import { KV } from '../kv.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { Localized, SourceKind } from './kind.ts'
import { cursorAt, pause, pollThreads as pollEach, POLL_HORIZON_MS } from './poll.ts'
import { ciFailures, ciSummary, gitcodeThreadContext, pullChecks } from './gitcode-read.ts'
import { gitcodeLink, sendGitcode } from './gitcode-channel.ts'
import { branchCiTrigger, ciTrigger, commentTrigger, CommentSchema, gitcodeAddress, gitcodeChannel, isHumanLogin, issueTrigger, IssueSchema, mrTrigger, SOURCE, threadId }
  from './gitcode-trigger.ts'
import { observePull, pullsOf, readPull } from './gitcode-pull.ts'
import { z } from 'zod'

const GitcodeConfigSchema = GitcodeAccountsSchema.extend({
  pollSeconds: z.number().int().min(60).max(3600).default(60),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
  observeIssues: z.boolean().default(false), observePulls: z.boolean().default(false),
  observeComments: z.boolean().default(false), observeCi: z.boolean().default(false),
}).strict()
export type GitcodeConfig = z.infer<typeof GitcodeConfigSchema>
const OBSERVED = { issues: 'observeIssues', pulls: 'observePulls', comments: 'observeComments', ci: 'observeCi' } as const
type Scope = keyof typeof OBSERVED
function scopeOf(meta: Record<string, unknown>): Scope | undefined {
  if (meta.ci === true) return typeof meta.branch === 'string' ? 'ci' : undefined
  if (meta.kind === 'issue') return 'issues'
  if (meta.isPr === true) return meta.kind === 'conversation' || meta.kind === 'inline' ? 'comments' : 'pulls'
  return meta.kind === 'conversation' || meta.kind === 'inline' ? 'comments' : undefined
}
export const gitcodeKind: SourceKind<GitcodeConfig> = {
  kind: SOURCE,
  title: { zh: 'GitCode', en: 'GitCode' },
  description: { zh: '智能体的 GitCode 账号；接收仓库里 @ 它的讨论、已订阅 Issue 与 MR 的评论、CI 变化和 MR 合并关闭。',
    en: 'The agent\'s GitCode account; receives mentions in the repository, comments on subscribed Issues and MRs, CI changes, and MR merge or close.' },
  schema: GitcodeConfigSchema,
  fields: [
    { key: 'repository', type: 'text', pattern: '[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+', label: { zh: '监听的仓库', en: 'Repository' },
      hint: { zh: '写作 owner/name。保存时检查智能体账号能否读取它，然后重启 dsh-superagent。', en: 'Written owner/name. Saving checks that the agent account can read it, then restarts dsh-superagent.' } },
    { key: 'fork', type: 'text', pattern: '([A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+)?', label: { zh: '智能体的 fork', en: 'Agent fork' },
      hint: { zh: '可留空。填写时，上游只读，执行器把改动推到 fork 并开跨仓库 MR。', en: 'May be empty. When set, upstream is read-only and the Executor pushes to the fork and opens a cross-repository MR.' } },
    { key: 'cli', type: 'text', label: { zh: '智能体的 GitCode CLI', en: 'Agent GitCode CLI' },
      hint: { zh: '命令名或绝对路径，通常是用 GC_CONFIG_DIR 登录智能体账号的 gitcode 包装脚本。', en: 'A command name or absolute path, usually a gitcode wrapper signed in to the agent account through GC_CONFIG_DIR.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' } },
    { key: 'observeIssues', type: 'switch', label: { zh: '接收仓库里的新 Issue', en: 'Receive new Issues in the repository' },
      hint: { zh: '打开后，没有 @ 智能体的新 Issue 也会收到，由策略的接收表决定是否成为候选。', en: 'New Issues that do not mention the agent are received too, and the Policy admission table decides whether they become candidates.' } },
    { key: 'observePulls', type: 'switch', label: { zh: '接收仓库里的新 MR', en: 'Receive new merge requests in the repository' },
      hint: { zh: '打开后，没有 @ 智能体的新 MR 也会收到，由策略的接收表决定是否成为候选。', en: 'New merge requests that do not mention the agent are received too, and the Policy admission table decides whether they become candidates.' } },
    { key: 'observeComments', type: 'switch', label: { zh: '接收仓库里的评论', en: 'Receive comments in the repository' },
      hint: { zh: '打开后，Issue 和 MR 上没有 @ 智能体的评论也会收到。GitCode 没有仓库级 MR 评论流，MR 评论按更新的 MR 分批读取。', en: 'Comments and review comments that do not mention the agent are received too. GitCode has no repository-wide MR comment stream, so MR comments are read in batches of updated MRs.' } },
    { key: 'observeCi', type: 'switch', label: { zh: '接收 CI 状态', en: 'Receive CI status' },
      hint: { zh: '打开后，默认分支和工单 MR 的 CI 失败与恢复会收到。', en: 'Failures and recovery of the default branch and ticket-MR CI are received.' } }],
  scope: ({ meta }, config) => {
    const row = scopeOf(meta)
    return { listened: true, observed: row !== undefined && config[OBSERVED[row]], ...row ? { row } : {} }
  },
  health: ['gitcode'],
  channel: { send: sendGitcode, link: gitcodeLink },
  threadContext: gitcodeThreadContext,
  find: query => {
    const trimmed = query.trim()
    const number = /^#?(\d+)$/.exec(trimmed)?.[1]
    if (number) return { threads: [`${SOURCE}:issue:${number}`, `${SOURCE}:mr:${number}`], terms: [] }
    const url = /^https?:\/\/gitcode\.com\/[^/]+\/[^/]+\/(issues|merge_requests|pulls)\/(\d+)/i.exec(trimmed)
    if (!url) return { threads: [], terms: [] }
    const kind = url[1]!.toLowerCase() === 'issues' ? 'issue' : 'mr'
    return { threads: [`${SOURCE}:${kind}:${url[2]}`], terms: [] }
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) }).strict()).default([]),
      bots: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+(\[bot\])?$/) }).strict()).optional() }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的 GitCode 账号', en: 'GitCode accounts that may originate work' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9\\-_]+' }] },
    { key: 'bots', type: 'rows', label: { zh: '评论可以成为候选的机器人', en: 'Bots whose comments may become candidates' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9\\-_]+(\\[bot\\])?' }] }],
    explicit: { zh: '名单里的账号在 Issue 或评论里 @ 智能体的账号。', en: 'An account on the list mentions the agent\'s account in an Issue or a comment.' },
    rows(stored) {
      const config = GitcodeConfigSchema.partial().parse(stored)
      const note = (observed: boolean | undefined) => observed ? { zh: '全部', en: 'All' } : { zh: '仅 @', en: '@ only' }
      const row = (id: Scope, label: Localized) => ({ id, label, note: note(config[OBSERVED[id]]),
        cells: { listedUnaddressed: !!config[OBSERVED[id]], unlistedAddressed: true, unlistedUnaddressed: !!config[OBSERVED[id]] } })
      return [row('issues', { zh: '新 Issue', en: 'New Issues' }), row('pulls', { zh: '新 MR', en: 'New merge requests' }),
        row('comments', { zh: '评论', en: 'Comments' }),
        { id: 'ci', label: { zh: 'CI', en: 'CI' }, note: config.observeCi ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: !!config.observeCi } }]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_SUPERAGENT_GITCODE_REPOSITORY', description: { zh: '这个来源监听的上游仓库，owner/name。', en: 'The upstream repository this Source watches, as owner/name.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_FORK', description: { zh: '智能体的 fork，owner/name；为空时可直接推上游。', en: 'The agent\'s fork as owner/name; empty when upstream may be pushed.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_ACCOUNT', description: { zh: '智能体的 GitCode 账号；gitcode 以它登录。', en: 'The agent\'s GitCode account; gitcode is signed in to it.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_COMMIT_EMAIL', description: { zh: '智能体账号的提交邮箱。', en: 'Commit email of the agent\'s account.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_NUMBER', description: { zh: '接下工单的 Issue 或 MR 编号；工单不是从 GitCode 来的时为空。', en: 'Number of the Issue or MR that started the ticket; empty otherwise.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_PR_HEAD', description: { zh: 'MR head 的仓库和引用，写作 <owner/name>:<ref>；不是 MR 时为空。', en: 'The MR head repository and ref as <owner/name>:<ref>; empty when it was not an MR.' } },
      { key: 'DSH_SUPERAGENT_GITCODE_PR_SHA', description: { zh: 'MR head 的 commit SHA；不是 MR 时为空。', en: 'Head commit SHA of the MR; empty when it was not an MR.' } },
    ],
    values: ({ deployment, trigger }) => {
      const gitcode = deployment.gitcode
      const number = trigger?.threads[0]?.source === SOURCE ? Number(trigger.meta.number) || 0 : 0
      return { DSH_SUPERAGENT_GITCODE_REPOSITORY: gitcode?.repository ?? '', DSH_SUPERAGENT_GITCODE_FORK: gitcode?.fork ?? '',
        DSH_SUPERAGENT_GITCODE_ACCOUNT: gitcode?.login ?? '', DSH_SUPERAGENT_GITCODE_COMMIT_EMAIL: gitcode?.noreply ?? '',
        DSH_SUPERAGENT_GITCODE_NUMBER: number ? String(number) : '',
        DSH_SUPERAGENT_GITCODE_PR_HEAD: typeof trigger?.meta.prHead === 'string' ? trigger.meta.prHead : '',
        DSH_SUPERAGENT_GITCODE_PR_SHA: typeof trigger?.meta.prSha === 'string' ? trigger.meta.prSha : '' }
    },
  },
  facts: (deployment): Record<string, Localized | string> => deployment?.gitcode ? {
    cli: { zh: `当前账号 @${deployment.gitcode.login}，fork ${deployment.gitcode.fork || '未设置'}`, en: `Current account @${deployment.gitcode.login}, fork ${deployment.gitcode.fork || 'not set'}` },
  } : {},
}
export const name = 'dsh-superagent-gitcode'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(gitcodeKind), 'gitcode: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, gitcodeKind)
    const controller = new AbortController()
    // Unhandled rejections terminate the DSH process, so a failure escaping the loop is reported as source health instead.
    const running = watch(source, controller.signal).catch((error: unknown) => { source.report('gitcode', { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  })
}

const iso = (value: string | null | undefined): string => value ? new Date(value).toISOString() : new Date().toISOString()
interface Round { started: string; signal?: AbortSignal | undefined; failures: string[]; tally: Tally; updatedPulls: number[] }
const newRound = (signal?: AbortSignal): Round => ({ started: new Date().toISOString(), signal, failures: [], tally: { skipped: 0 }, updatedPulls: [] })
const stopped = (ctx: SourceContext, round: Round): boolean => !!round.signal?.aborted || !ctx.config(SOURCE)
const NotificationsSchema = z.looseObject({ list: z.array(z.looseObject({ id: z.string(), type: z.string().nullish(), html_url: z.string(),
  content: z.string().nullish(), actor: z.looseObject({ login: z.string() }).nullish(), repository: z.looseObject({ full_name: z.string() }).nullish(),
  created_at: z.string().nullish() })) })
const StoredStream = z.object({ since: z.string(), started: z.record(z.string(), z.string()) })
type StreamState = z.infer<typeof StoredStream>

/** Polls mention notifications since the cursor and resolves each to the comment it names. */
async function pollNotifications(ctx: SourceContext, round: Round): Promise<void> {
  const { state } = ctx
  const gitcode = gitcodeOf(ctx.deployment)
  const since = state.get(KV.gitcode.since) ?? round.started
  if (state.get(KV.gitcode.since) === undefined) state.set(KV.gitcode.since, since)
  const commands = ctx.commands.withSignal(round.signal)
  const result = NotificationsSchema.parse(await commands.gitcodeApi(z.unknown(),
    `notifications?all=true&per_page=100&since=${encodeURIComponent(since)}`))
  let newest = since
  for (const item of result.list) {
    if (stopped(ctx, round)) return
    if (!item.repository || item.repository.full_name.toLowerCase() !== gitcode.repository.toLowerCase()) continue
    if (item.actor && item.actor.login.toLowerCase() === gitcode.login.toLowerCase()) continue
    if (item.type !== 'mention') continue
    const address = gitcodeAddress(item.html_url, gitcode.repository)
    if (!address) continue
    const url = item.html_url.split(/[?#]/)[0]!
    if (address.comment === undefined) {
      await ctx.receive({ id: key('gitcode-notice', item.id), source: SOURCE, threads: [{ source: SOURCE, id: threadId(address.kind, address.number) }],
        actor: { source: SOURCE, id: item.actor?.login ?? '' }, human: isHumanLogin({ login: item.actor?.login ?? '' }), at: iso(item.created_at), text: item.content ?? '',
        addressed: 'mention', channel: gitcodeChannel(address.kind, address.number), url, meta: { number: address.number, isPr: address.kind === 'mr', kind: 'conversation', notificationId: item.id } })
      continue
    }
    const path = address.kind === 'issue' ? `issues/${address.number}/comments` : `pulls/${address.number}/comments`
    const listed = await ctx.commands.withSignal(round.signal).gitcodeApi(z.array(z.unknown()), `repos/${gitcode.repository}/${path}?per_page=100&page=1`)
    const comment = validItems(z.looseObject({ id: z.number() }).and(z.record(z.string(), z.unknown())), listed)
      .find(item => item.id === address.comment)
    if (!comment) continue
    const style = comment.comment_type === 'diff_comment' ? 'inline' as const : 'conversation' as const
    await ctx.receive(commentTrigger(comment as never, { kind: address.kind, number: address.number, url }, style, gitcode.login))
  }
  const times = result.list.map(item => Date.parse(item.created_at ?? '')).filter(Number.isFinite)
  if (times.length) newest = cursorAt(new Date(Math.max(...times)).toISOString())
  else newest = cursorAt(round.started)
  if (Date.parse(newest) > Date.parse(since)) state.set(KV.gitcode.since, newest)
}
/** True when an item's `created_at` is at or after its stream's start and inside the polling horizon. */
const fresh = (at: string | null | undefined, started: string | undefined, horizon: number): boolean =>
  !!started && Date.parse(at ?? '') >= Math.max(Date.parse(started), horizon)
/** Polls a repository-wide list since its cursor, receiving each new item and stepping the cursor past the newest. */
async function pollStream(ctx: SourceContext, round: Round, id: string, path: string, items: (raw: unknown[]) => Trigger[]): Promise<void> {
  const { state } = ctx
  const name = KV.gitcode.stream(id)
  const stored = StoredStream.parse(state.get(name) ?? { since: round.started, started: { [id]: round.started } })
  const started = stored.started[id] ?? round.started
  const horizon = Math.floor((Date.parse(round.started) - POLL_HORIZON_MS) / 3_600_000) * 3_600_000
  const since = new Date(Math.max(Date.parse(stored.since), horizon)).toISOString()
  const listed = z.array(z.unknown()).parse(await ctx.commands.withSignal(round.signal).gitcodeApi(z.array(z.unknown()),
    `repos/${gitcodeOf(ctx.deployment).repository}/${path}&updated_after=${encodeURIComponent(since)}`))
  const triggers = items(listed).filter(trigger => fresh(trigger.at, started, horizon))
  for (const trigger of triggers) {
    if (stopped(ctx, round)) return
    await ctx.receive(trigger)
  }
  const newest = Math.max(...listed.map(item => Date.parse((item as { updated_at?: string }).updated_at ?? '')).filter(Number.isFinite))
  const moved = Number.isFinite(newest) ? cursorAt(new Date(newest).toISOString()) : since
  state.set(name, { since: Date.parse(moved) > Date.parse(since) ? moved : since, started: { ...stored.started, [id]: started } })
}
async function pollRepository(ctx: SourceContext, round: Round): Promise<void> {
  const config = ctx.config<GitcodeConfig>(SOURCE)
  if (!config) return
  const login = gitcodeOf(ctx.deployment).login
  if (config.observeIssues) {
    try { await pollStream(ctx, round, 'issues', 'issues?state=all&sort=updated&direction=asc&per_page=100', raw =>
      validItems(IssueSchema, raw, round.tally).filter(issue => issue.user.login.toLowerCase() !== login.toLowerCase()).map(issue => issueTrigger(issue, login))) }
    catch (error) { if (!stopped(ctx, round)) round.failures.push(`issues: ${String(error)}`) }
  }
  if (config.observeComments) {
    try { await pollStream(ctx, round, 'issue-comments', 'issues/comments?sort=updated&direction=asc&per_page=100', raw =>
      validItems(CommentListSchema, raw, round.tally).filter(item => item.user.login.toLowerCase() !== login.toLowerCase()).map(item => {
        const number = Number(item.target?.issue?.number)
        return commentTrigger(item, { kind: 'issue', number, url: `https://gitcode.com/${gitcodeOf(ctx.deployment).repository}/issues/${number}` }, 'conversation', login)
      })) }
    catch (error) { if (!stopped(ctx, round)) round.failures.push(`issue comments: ${String(error)}`) }
  }
  if (config.observePulls) {
    try { await pollStream(ctx, round, 'pulls', 'pulls?state=all&sort=updated&direction=asc&per_page=100', raw =>
      validItems(IssueSchema, raw, round.tally).map(issue => { round.updatedPulls.push(Number(issue.number)); return issue })
        .filter(mr => mr.user.login.toLowerCase() !== login.toLowerCase()).map(mr => mrTrigger(mr, login))) }
    catch (error) { if (!stopped(ctx, round)) round.failures.push(`merge requests: ${String(error)}`) }
  }
  if (config.observeComments) await pollPullComments(ctx, round)
}
const CommentListSchema = z.looseObject({ id: z.number(), body: z.string().nullish(), user: z.looseObject({ login: z.string() }),
  created_at: z.string().nullish(), updated_at: z.string().nullish(), comment_type: z.string().nullish(), discussion_id: z.string().nullish(),
  diff_position: z.looseObject({ start_new_line: z.number().nullish(), end_new_line: z.number().nullish() }).nullish(),
  target: z.looseObject({ issue: z.looseObject({ number: z.union([z.string(), z.number()]) }).nullish() }).nullish() })
/** Polls comments of updated MRs, bounded to 20 per round; a pending queue keeps unwritten MRs for the next round. */
async function pollPullComments(ctx: SourceContext, round: Round): Promise<void> {
  const { state } = ctx
  const stored = state.get(KV.gitcode.prComments)
  const since = stored?.since ?? round.started
  const pending = stored?.pending ?? []
  const queue = [...new Set([...pending, ...round.updatedPulls])]
  const batch = queue.slice(0, 20)
  const remaining = queue.slice(20)
  const login = gitcodeOf(ctx.deployment).login
  let newest = Date.parse(since)
  for (const number of batch) {
    if (stopped(ctx, round)) return
    try {
      const comments = validItems(CommentSchema, z.array(z.unknown()).parse(await ctx.commands.withSignal(round.signal).gitcodeApi(z.array(z.unknown()),
        `repos/${gitcodeOf(ctx.deployment).repository}/pulls/${number}/comments?per_page=100&page=1`)), round.tally)
      for (const comment of comments) {
        if (comment.user.login.toLowerCase() === login.toLowerCase()) continue
        if (Date.parse(comment.updated_at ?? comment.created_at ?? '') < Date.parse(since)) continue
        newest = Math.max(newest, Date.parse(comment.updated_at ?? comment.created_at ?? ''))
        const style = comment.comment_type === 'diff_comment' ? 'inline' as const : 'conversation' as const
        await ctx.receive(commentTrigger(comment, { kind: 'mr', number }, style, login))
      }
    } catch (error) { if (!stopped(ctx, round)) { round.failures.push(`MR #${number} comments: ${String(error)}`); remaining.push(number) } }
  }
  state.set(KV.gitcode.prComments, { since: remaining.length ? since : new Date(newest || Date.parse(since)).toISOString(), pending: remaining })
}
/** Follows open tickets' MRs, their CI, and the default branch's CI. */
async function pollTicketPulls(ctx: SourceContext, round: Round): Promise<void> {
  const config = ctx.config<GitcodeConfig>(SOURCE)
  if (!config) return
  for (const ticket of ctx.tickets.open()) {
    for (const number of pullsOf(ticket, true)) {
      if (stopped(ctx, round)) return
      try {
        const pull = await readPull(ctx, number, round.signal)
        await observePull(ctx, pull)
        if (config.observeCi) await pollCi(ctx, round, pull)
      } catch (error) { if (!stopped(ctx, round)) round.failures.push(`MR #${number}: ${String(error)}`) }
    }
  }
  if (config.observeCi) await pollBranchCi(ctx, round).catch(error => { if (!stopped(ctx, round)) round.failures.push(`branch CI: ${String(error)}`) })
}
async function pollCi(ctx: SourceContext, round: Round, pull: { number: number; html_url: string; user: { login: string }; head: { sha: string } }): Promise<void> {
  const snapshot = await pullChecks(ctx.commands.withSignal(round.signal), pull.head.sha)
  const failures = ciFailures(snapshot)
  const previous = ctx.state.get(KV.gitcode.ci(pull.number))
  let revision = previous?.revision ?? 0
  if (previous && JSON.stringify(failures) !== previous.fingerprint) {
    revision += 1
    await ctx.receive(ciTrigger(pull, revision, ciSummary(snapshot, `MR #${pull.number}`, `gitcode/mrs/${pull.number}/checks`)))
  }
  ctx.state.set(KV.gitcode.ci(pull.number), { fingerprint: JSON.stringify(failures), revision })
}
const RunSchema = z.looseObject({ name: z.string().nullish(), status: z.string().nullish(), conclusion: z.string().nullish(),
  created_at: z.string().nullish(), sha: z.string().nullish() })
async function pollBranchCi(ctx: SourceContext, round: Round): Promise<void> {
  const gitcode = gitcodeOf(ctx.deployment)
  const commands = ctx.commands.withSignal(round.signal)
  const branch = z.looseObject({ default_branch: z.string().nullish() }).parse(await commands.gitcode(['repo', 'view', gitcode.repository, '--json'])).default_branch ?? 'main'
  const runs = z.array(z.unknown()).parse(await commands.gitcode(['actions', 'run', 'list', '-R', gitcode.repository, '--branch', branch, '--json']))
  const latest = validItems(RunSchema, runs).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0]
  const failures = latest && latest.conclusion && !['success', 'neutral', 'skipped'].includes(latest.conclusion) ? [latest.name ?? 'Actions'] : []
  const previous = ctx.state.get(KV.gitcode.branchCi)
  let revision = previous?.revision ?? 0
  const known = previous?.branch === branch ? previous.failures : undefined
  if (known && JSON.stringify(failures) !== JSON.stringify(known)) {
    revision += 1
    const summary = failures.length ? `CI failed on ${branch}: ${failures.join(', ')}` : `CI passed on ${branch}`
    await ctx.receive(branchCiTrigger(branch, latest?.sha ?? '', revision, summary, `https://gitcode.com/${gitcode.repository}/actions`))
  }
  ctx.state.set(KV.gitcode.branchCi, { branch, failures, revision })
}
/** Polls subscribed Issue/MR Threads for comments that did not arrive through notifications. */
async function pollThreads(ctx: SourceContext, round: Round): Promise<void> {
  await pollEach(ctx, SOURCE, () => stopped(ctx, round), async thread => {
    const [kind, raw] = thread.key.split(':').slice(1)
    if (kind !== 'issue' && kind !== 'mr') return
    const number = Number(raw)
    const baseline = ctx.state.get(KV.gitcode.thread(thread.key)) ?? thread.lastAt ?? thread.createdAt
    const listed = await ctx.commands.withSignal(round.signal).gitcodeApi(z.array(z.unknown()),
      `repos/${gitcodeOf(ctx.deployment).repository}/${kind === 'issue' ? 'issues' : 'pulls'}/${number}/comments?per_page=100&page=1`)
    const login = gitcodeOf(ctx.deployment).login
    let newest = Date.parse(baseline)
    for (const comment of validItems(CommentSchema, listed, round.tally)) {
      if (comment.user.login.toLowerCase() === login.toLowerCase()) continue
      const at = Date.parse(comment.updated_at ?? comment.created_at ?? '')
      // The first poll starts from the Thread's newest known event, so subscribing never replays its history.
      if (!Number.isFinite(at) || at <= Date.parse(baseline)) continue
      newest = Math.max(newest, at)
      await ctx.receive(commentTrigger(comment, { kind, number }, comment.comment_type === 'diff_comment' ? 'inline' : 'conversation', login))
    }
    if (Number.isFinite(newest)) ctx.state.set(KV.gitcode.thread(thread.key), new Date(newest).toISOString())
  })
}
/**
 * One polling round: notifications, observed repository streams, open tickets' MRs and CI, then subscribed Threads.
 * Each step fails independently so all steps run before the round reports a failure.
 */
export async function pollRound(ctx: SourceContext, signal?: AbortSignal): Promise<number> {
  const config = ctx.config<GitcodeConfig>(SOURCE)
  if (!ctx.deployment.gitcode) return config?.pollSeconds ?? 60
  const round = newRound(signal)
  const notified = await pollNotifications(ctx, round).then(() => ({ error: undefined }), (error: unknown) => ({ error }))
  await pollRepository(ctx, round)
  await pollTicketPulls(ctx, round)
  await pollThreads(ctx, round)
  if ('error' in notified && notified.error) throw notified.error
  if (signal?.aborted) return ctx.config<GitcodeConfig>(SOURCE)?.pollSeconds ?? 60
  if (round.failures.length) throw new Error(`${round.failures.length} GitCode reads failed: ${round.failures.slice(0, 3).join('; ')}`)
  const skipped = round.tally.skipped ? `; ${round.tally.skipped} unreadable items skipped` : ''
  ctx.report('gitcode', { state: 'ready', detail: `Polled at ${round.started}${skipped}`, at: round.started })
  return ctx.config<GitcodeConfig>(SOURCE)?.pollSeconds ?? 60
}
async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  let failures = 0
  await ctx.ready
  if (!ctx.configured()) { ctx.report('gitcode', health('paused', 'setupPending')); return }
  if (!ctx.deployment.gitcode || ctx.problem) {
    ctx.report('gitcode', ctx.problem ? { state: 'paused', detail: ctx.problem.detail } : health('paused', 'sourceOff'))
    return
  }
  while (!signal.aborted) {
    const config = ctx.config<GitcodeConfig>(SOURCE)
    try {
      if (config) { await pollRound(ctx, signal); failures = 0 }
      else ctx.report('gitcode', health('paused', 'sourceOff'))
    } catch (error) {
      failures += 1
      if (!signal.aborted && failures >= (config?.failuresBeforeError ?? 1)) ctx.report('gitcode', { state: 'error', detail: String(error) })
    }
    await pause(Math.max(config?.pollSeconds ?? 60, 60) * 1000, signal)
  }
}
