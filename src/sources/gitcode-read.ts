/** Read-only GitCode repository, conversation, and CI inspection for assessments and workers. */
import { z } from 'zod'
import type { ThreadFact } from '../core/index.ts'
import { gitcodeOf } from '../deployment.ts'
import { validItems, type Commands, type Tally } from '../infra/commands.ts'
import { ciCounts, ciFailures, ciSummary, type CiSnapshot } from './github-read.ts'
import { CommentSchema, IssueSchema, isHumanLogin, threadId, type GitcodeComment, type GitcodeIssue } from './gitcode-trigger.ts'
import type { ContextMessage, ThreadContext } from './kind.ts'

export { ciCounts, ciFailures, ciSummary }
export type { CiSnapshot }

const RunSchema = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), name: z.string().nullish(), status: z.string().nullish(),
  conclusion: z.string().nullish(), created_at: z.string().nullish() })
type Run = z.infer<typeof RunSchema>
const MrSchema = IssueSchema.extend({ head: z.looseObject({ ref: z.string(), sha: z.string() }).nullish(), merged_at: z.string().nullish() })
const ReportSchema = IssueSchema.extend({ head: z.looseObject({ ref: z.string(), sha: z.string() }).nullish(), merged_at: z.string().nullish() })

/** Reads CI runs for a commit and normalizes the newest run into the shared CI snapshot. */
export async function pullChecks(commands: Commands, head: string): Promise<CiSnapshot> {
  const repository = gitcodeOf(commands.deployment).repository
  const runs = z.array(z.unknown()).parse(await commands.gitcode(['actions', 'run', 'list', '-R', repository, '--commit', head, '--json', '--paginate']))
  const latest = validItems(RunSchema, runs, { skipped: 0 }).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0]
  const checks = latest ? [{ name: latest.name ?? 'Actions', status: latest.status ?? 'completed',
    conclusion: latest.conclusion ?? (latest.status === 'completed' ? 'success' : null) }] : []
  return { head, checks, statuses: [] }
}

/** Reads a non-hidden file or directory listing from the default branch through the GitCode CLI. */
export async function readRepositoryPath(commands: Commands, path: string, kind: 'file' | 'directory'): Promise<string> {
  const parts = path.split('/').filter(part => part && part !== '.')
  if (parts.some(part => part === '..' || part.startsWith('.') || part === 'node_modules')) throw new Error('Only non-hidden repository source paths are available')
  const repository = gitcodeOf(commands.deployment).repository
  const cli = gitcodeOf(commands.deployment).cli
  const view = z.looseObject({ default_branch: z.string().nullish() })
  const branch = view.parse(await commands.gitcode(['repo', 'view', repository, '--json'])).default_branch ?? 'main'
  if (kind === 'file') {
    return commands.run(cli, ['repo', 'contents', 'view', parts.join('/'), '--ref', branch, '--no-interactive', '--no-update-check'])
  }
  const listed = z.array(z.string()).parse(await commands.gitcode(['repo', 'contents', 'list', parts.join('/'), '--ref', branch, '--json']))
  const prefix = parts.length ? `${parts.join('/')}/` : ''
  return [...new Set(listed.map(item => item.startsWith(prefix) ? item.slice(prefix.length).split('/')[0]! : item)
    .filter(name => name && !name.startsWith('.') && name !== 'node_modules'))].sort().join('\n')
}

const iso = (value: string | null | undefined): string => value ?? ''
/** Prefixes a repository-relative GitCode path with the configured upstream, as `gitcodeApi` requires. */
const scoped = (commands: Commands, path: string): string => `repos/${gitcodeOf(commands.deployment).repository}/${path}`
const lineOf = (comment: GitcodeComment): number | undefined => comment.diff_position?.start_new_line ?? undefined
/** Formats a GitCode comment as a model-facing message; bot markers keep bot messages from authorizing work. */
function messageOf(comment: GitcodeComment, text: string, id: string): ContextMessage {
  const line = lineOf(comment)
  return { id, from: comment.user.login, at: iso(comment.created_at), text,
    ...!isHumanLogin(comment.user) ? { bot: true as const } : {}, ...(line != null ? { line } : {}) }
}
const place = (comment: GitcodeComment): string => {
  const start = comment.diff_position?.start_new_line, end = comment.diff_position?.end_new_line
  return start == null ? '' : `L${start}-L${end ?? start}`
}
/** Flattens a PR comment and its nested replies, preserving the root's id for `reply_to`. */
function discussionMessages(comments: GitcodeComment[]): ContextMessage[] {
  return comments.flatMap(root => {
    const first = messageOf(root, [place(root), root.body ?? ''].filter(Boolean).join('\n\n'), String(root.id))
    const replies = (root.reply ?? []) as unknown[]
    return [first, ...validItems(CommentSchema, replies).map(reply => ({ ...messageOf(reply, reply.body ?? '', String(reply.id)), reply_to: String(root.id) }))]
  })
}

/**
 * Reads a GitCode Issue or MR, a page of its comments, an inline discussion, or a CI snapshot as model-facing
 * `{ id, from, at, text, reply_to?, line? }` messages rather than raw API records.
 */
export async function readGitcode(commands: Commands, resource: string): Promise<unknown> {
  const commit = /^gitcode\/commits\/([0-9a-f]{7,40})\/checks$/.exec(resource)
  if (commit) return pullChecks(commands, commit[1]!)
  const match = /^gitcode\/(issues|mrs)\/([1-9]\d*)(?:\/(comments|checks|thread)(?:\/([^/]+))?)?$/.exec(resource)
  if (!match) throw new Error('Use gitcode/issues/<number>, gitcode/mrs/<number>, or append /comments/<page>, /thread/<discussion-id> or /checks; or gitcode/commits/<sha>/checks')
  const [, group, number, section, argument] = match
  const kind = group === 'issues' ? 'issue' : 'mr'
  const base = scoped(commands, kind === 'issue' ? `issues/${number}` : `pulls/${number}`)
  if (section === 'checks') {
    if (kind === 'issue') throw new Error('Checks require a merge request')
    const mr = MrSchema.parse(await commands.gitcodeApi(MrSchema, base))
    if (!mr.head) throw new Error('The merge request has no head commit')
    return pullChecks(commands, mr.head.sha)
  }
  if (section === 'thread') {
    if (kind === 'issue') throw new Error('Inline discussions require a merge request')
    if (!argument) throw new Error('Name the discussion by its id: gitcode/mrs/<number>/thread/<discussion-id>')
    const comments = await commands.gitcodeApi(z.array(z.unknown()), `${base}/comments?per_page=100&page=1`)
    const thread = validItems(CommentSchema, comments).filter(comment => comment.discussion_id === argument)
    if (!thread.length) throw new Error('No review comment of this MR has that discussion id')
    return { messages: discussionMessages(thread) }
  }
  if (!section) {
    const item = ReportSchema.parse(await commands.gitcodeApi(ReportSchema, base))
    const message = messageOf({ ...item, id: Number(item.number), user: item.user, body: item.body, created_at: item.created_at } as GitcodeComment,
      `${item.title}\n\n${item.body ?? ''}`, String(item.number))
    return { number: Number(item.number), title: item.title, state: item.state,
      ...item.head ? { head: item.head.ref, sha: item.head.sha } : {}, ...item.merged_at ? { merged: true } : {}, ...message }
  }
  const page = Number(argument ?? '1')
  const listed = await commands.gitcodeApi(z.array(z.unknown()), `${base}/comments?per_page=20&page=${page}`)
  const tally: Tally = { skipped: 0 }
  const comments = validItems(CommentSchema, listed, tally)
  return { messages: discussionMessages(comments), ...tally.skipped ? { skipped: tally.skipped } : {},
    ...comments.length === 20 ? { next_resource: `gitcode/${group}/${number}/comments/${page + 1}` } : {} }
}

/** Reads one page of an Issue or MR conversation, with the description first on page 1. */
async function conversationPage(commands: Commands, trigger: { meta: Record<string, unknown> }, number: number, page: number) {
  const kind = trigger.meta.isPr === true ? 'mr' : 'issue'
  const messages: ContextMessage[] = []
  if (page === 1) {
    const item = kind === 'issue' ? await commands.gitcodeApi(IssueSchema, scoped(commands, `issues/${number}`)) : await commands.gitcodeApi(MrSchema, scoped(commands, `pulls/${number}`))
    messages.push(messageOf({ ...item, id: Number(item.number), user: item.user, body: item.body, created_at: item.created_at } as GitcodeComment,
      `${item.title}\n\n${item.body ?? ''}`, String(item.number)))
  }
  const path = scoped(commands, kind === 'issue' ? `issues/${number}/comments?per_page=100&page=${page}` : `pulls/${number}/comments?per_page=100&page=${page}`)
  const listed = await commands.gitcodeApi(z.array(z.unknown()), path)
  const tally: Tally = { skipped: 0 }
  const comments = validItems(CommentSchema, listed, tally)
    .filter(comment => kind === 'issue' || comment.comment_type !== 'diff_comment')
  messages.push(...comments.flatMap(comment => discussionMessages([comment])))
  return { messages, next_resource: listed.length === 100 ? String(page + 1) : null, ...tally.skipped ? { skipped: tally.skipped } : {} }
}

/**
 * Context reader for a GitCode Trigger: reads an inline discussion for a review comment, or the Issue/MR
 * conversation by page otherwise. Inline comments carry line numbers but no file path.
 */
export const gitcodeThreadContext: ThreadContext<unknown> = {
  messageId: trigger => trigger.url ?? String(trigger.meta.commentId ?? trigger.meta.number ?? ''),
  read: async (commands, trigger, part, cursor) => {
    if (typeof trigger.meta.branch === 'string') {
      const message = { id: trigger.url ?? trigger.id, from: 'CI', at: trigger.at, text: trigger.text, bot: true as const }
      return { messages: [message], body: { status: 'branch_ci', messages: [message] }, status: 'branch_ci' }
    }
    const number = Number(trigger.meta.number)
    if (trigger.meta.kind === 'inline' && typeof trigger.meta.discussion === 'string') {
      const comments = await commands.gitcodeApi(z.array(z.unknown()), scoped(commands, `pulls/${number}/comments?per_page=100&page=1`))
      const thread = validItems(CommentSchema, comments).filter(comment => comment.discussion_id === trigger.meta.discussion)
      const messages = discussionMessages(thread)
      const read = part === 'thread' ? messages : messages.slice(0, 1)
      return { messages: read, body: { status: 'review_thread', messages: read }, status: 'review_thread' }
    }
    const body = await conversationPage(commands, trigger, number, Number(cursor ?? '1'))
    return { messages: body.messages, next: body.next_resource ?? undefined, body }
  },
}
