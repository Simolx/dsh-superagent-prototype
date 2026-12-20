/** Normalizes GitCode Issues, merge requests, comments, and CI transitions into domain Triggers. */
import { z } from 'zod'
import { key, type ChannelRef, type Trigger } from '../core/index.ts'
import { escapeRegExp, sameName } from '../infra/text.ts'

export const SOURCE = 'gitcode'
export type GitcodeKind = 'issue' | 'mr'
/** Thread id within the Source: `issue:<n>` or `mr:<n>`. Numbers are independent, so the kind is part of the key. */
export const threadId = (kind: GitcodeKind, number: number): string => `${kind}:${number}`
/** GitCode reply address: an Issue or MR conversation, or an inline review discussion when `discussion` is present. */
export const gitcodeChannel = (kind: GitcodeKind, number: number, url?: string, discussion?: string): ChannelRef =>
  ({ source: SOURCE, thread: threadId(kind, number),
    address: { kind, number: String(number), ...(url ? { url } : {}), ...(discussion ? { discussion } : {}) } })
export const gitcodePage = (repository: string, kind: GitcodeKind, number: number): string =>
  `https://gitcode.com/${repository}/${kind === 'issue' ? 'issues' : 'merge_requests'}/${number}`
/** The GitCode user fields a Trigger needs; `type` is `User` or a bot marker when present. */
export const GitcodeUserSchema = z.looseObject({ login: z.string(), type: z.string().nullish(), name: z.string().nullish() })
export type GitcodeUser = z.infer<typeof GitcodeUserSchema>

/** A GitCode comment; `discussion_id` identifies an inline review discussion, whose `reply` holds its answers. */
export const CommentSchema = z.looseObject({
  id: z.number(), body: z.string().nullish(), user: GitcodeUserSchema,
  created_at: z.string().nullish(), updated_at: z.string().nullish(),
  discussion_id: z.string().nullish(), comment_type: z.string().nullish(),
  diff_position: z.looseObject({ start_new_line: z.number().nullish(), end_new_line: z.number().nullish() }).nullish(),
  reply: z.array(z.unknown()).nullish(),
})
export type GitcodeComment = z.infer<typeof CommentSchema>
/** An Issue as the list endpoints return it; `number` is a string in GitCode's JSON. */
export const IssueSchema = z.looseObject({
  number: z.union([z.string(), z.number()]), title: z.string(), body: z.string().nullish(), state: z.string().nullish(),
  created_at: z.string(), updated_at: z.string().nullish(), html_url: z.string(), user: GitcodeUserSchema,
  head: z.looseObject({ ref: z.string().nullish(), sha: z.string().nullish(), repo: z.looseObject({ full_name: z.string().nullish() }).nullish() }).nullish(),
})
export type GitcodeIssue = z.infer<typeof IssueSchema>
export interface GitcodeRef { kind: GitcodeKind; number: number; url?: string; prAuthor?: string }
const iso = (value: string | null | undefined): string => value ? new Date(value).toISOString() : new Date().toISOString()
/** Parses an Issue, MR, or discussion URL in `repository`; `did` names the discussion and `tid` the comment. */
export function gitcodeAddress(url: string, repository: string): { kind: GitcodeKind; number: number; discussion?: string; comment?: number } | undefined {
  let parsed: URL
  try { parsed = new URL(url) } catch { return undefined }
  if (!sameName(parsed.hostname, 'gitcode.com')) return undefined
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parts.length < 4) return undefined
  if (!sameName(`${parts[0]}/${parts[1]}`, repository)) return undefined
  const kind = parts[2] === 'issues' ? 'issue' : parts[2] === 'merge_requests' || parts[2] === 'pulls' ? 'mr' : undefined
  const number = Number(parts[3])
  if (!kind || !Number.isInteger(number) || number < 1) return undefined
  const discussion = parsed.searchParams.get('did') ?? undefined
  const comment = /^(?:tid-|comment_)(\d+)$/.exec(parsed.hash.slice(1))?.[1] ?? parsed.searchParams.get('tid')
  return { kind, number, ...(discussion ? { discussion } : {}), ...(comment ? { comment: Number(comment) } : {}) }
}
/** True when `text` mentions `login`, including GitCode's rendered `[@login](url)` form. */
export const mentions = (text: string, login: string): boolean =>
  new RegExp(`(?:^|[^a-zA-Z0-9_@])@${escapeRegExp(login)}(?![a-zA-Z0-9_-])`, 'i').test(text)
/** Ordinary accounts are human; a login ending in `[bot]` or a bot `type` is not. */
export const isHumanLogin = (user: { login: string; type?: string | null }): boolean =>
  !/\[bot\]$/i.test(user.login) && (user.type ?? 'User').toLowerCase() !== 'bot'
const author = (user: GitcodeUser, agent: string) =>
  ({ actor: { source: SOURCE, id: user.login }, human: isHumanLogin(user) && !sameName(user.login, agent) })
/** The line numbers of an inline review comment, which GitCode exposes without a file path. */
function commentPlace(comment: GitcodeComment): string {
  const start = comment.diff_position?.start_new_line, end = comment.diff_position?.end_new_line
  return start == null ? '' : `L${start}-L${end ?? start}`
}
/** Builds a Trigger for a conversation or inline review comment; the id includes `updated_at`, so edits are new events. */
export function commentTrigger(comment: GitcodeComment, ref: GitcodeRef, style: 'conversation' | 'inline', agent: string): Trigger {
  const version = comment.updated_at ?? comment.created_at ?? ''
  const place = style === 'inline' ? commentPlace(comment) : ''
  return {
    id: key('gitcode-comment', threadId(ref.kind, ref.number), String(comment.id), version),
    source: SOURCE, threads: [{ source: SOURCE, id: threadId(ref.kind, ref.number) }], ...author(comment.user, agent),
    at: iso(comment.updated_at ?? comment.created_at), text: [place, comment.body ?? ''].filter(Boolean).join('\n\n'),
    ...(mentions(comment.body ?? '', agent) ? { addressed: 'mention' as const } : {}),
    channel: gitcodeChannel(ref.kind, ref.number, ref.url, style === 'inline' ? comment.discussion_id ?? undefined : undefined),
    ...(ref.url ? { url: ref.url } : {}),
    meta: { number: ref.number, isPr: ref.kind === 'mr', kind: style, commentId: comment.id,
      ...(comment.discussion_id ? { discussion: comment.discussion_id } : {}), ...(ref.prAuthor ? { prAuthor: ref.prAuthor } : {}) },
  }
}
/** Builds the Trigger for an Issue's title and body; body edits do not change its id. */
export function issueTrigger(issue: GitcodeIssue, agent: string): Trigger {
  const number = Number(issue.number)
  const body = issue.body ?? ''
  return { id: key('gitcode-issue', String(number)), source: SOURCE, threads: [{ source: SOURCE, id: threadId('issue', number) }],
    ...author(issue.user, agent), at: iso(issue.created_at), text: `${issue.title}\n\n${body}`,
    ...(mentions(body, agent) ? { addressed: 'mention' as const } : {}),
    channel: gitcodeChannel('issue', number, issue.html_url), url: issue.html_url, meta: { number, isPr: false, kind: 'issue' } }
}
/** Builds the Trigger for a merge request's title and body. Issue and MR numbers are independent, so the id differs. */
export function mrTrigger(mr: GitcodeIssue, agent: string): Trigger {
  const number = Number(mr.number)
  const body = mr.body ?? ''
  const head = mr.head?.ref && mr.head.sha ? { prHead: `${mr.head.repo?.full_name ?? ''}:${mr.head.ref}`, prSha: mr.head.sha } : {}
  return { id: key('gitcode-mr', String(number)), source: SOURCE, threads: [{ source: SOURCE, id: threadId('mr', number) }],
    ...author(mr.user, agent), at: iso(mr.created_at), text: `${mr.title}\n\n${body}`,
    ...(mentions(body, agent) ? { addressed: 'mention' as const } : {}),
    channel: gitcodeChannel('mr', number, mr.html_url), url: mr.html_url,
    meta: { number, isPr: true, kind: 'mr', prAuthor: mr.user.login, ...head } }
}
/** Builds a Trigger for a default-branch CI transition; default-branch CI has no person to reply to, so it has no channel. */
export function branchCiTrigger(branch: string, sha: string, revision: number, summary: string, url: string): Trigger {
  return { id: key('gitcode-ci', `branch:${branch}`, String(revision)), source: SOURCE,
    threads: [{ source: SOURCE, id: `ci:${branch}` }], actor: { source: SOURCE, id: '' }, human: false, at: new Date().toISOString(),
    text: summary, url, meta: { ci: true, branch, sha, revision } }
}
/** Builds a Trigger for an MR's CI transition, addressed to that MR's Thread. */
export function ciTrigger(mr: { number: number; html_url: string; user: { login: string } }, revision: number, summary: string): Trigger {
  return { id: key('gitcode-ci', String(mr.number), String(revision)), source: SOURCE, threads: [{ source: SOURCE, id: threadId('mr', mr.number) }],
    actor: { source: SOURCE, id: '' }, human: false, at: new Date().toISOString(),
    text: summary, channel: gitcodeChannel('mr', mr.number), url: mr.html_url,
    meta: { number: mr.number, isPr: true, prAuthor: mr.user.login, ci: true, revision } }
}
