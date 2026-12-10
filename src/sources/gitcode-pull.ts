/** Merge request binding, lifecycle observation, and terminal notices for GitCode tickets. */
import { z } from 'zod'
import { key, liveTicket, type Follow, type OutboundMessage, type Ticket } from '../core/index.ts'
import type { Deployment } from '../deployment.ts'
import { sameName } from '../infra/text.ts'
import type { SourceContext } from './host.ts'
import { gitcodePage, GitcodeUserSchema, SOURCE, threadId } from './gitcode-trigger.ts'

const PullSchema = z.looseObject({
  title: z.string().optional(), state: z.string(), html_url: z.string(), user: GitcodeUserSchema,
  body: z.string().nullish(), created_at: z.string().optional(), merged: z.boolean().optional(), merged_at: z.string().nullish(), closed_at: z.string().nullish(),
  head: z.looseObject({ sha: z.string(), ref: z.string(), repo: z.looseObject({ full_name: z.string() }).nullish() }),
})
export type Pull = z.infer<typeof PullSchema> & { number: number }
/** The number of a followed MR Thread, whose id is `mr:<number>`. */
const pullNumber = (thread: string): number | undefined => thread.startsWith(`${SOURCE}:mr:`) ? Number(thread.slice(`${SOURCE}:mr:`.length)) : undefined
export const pullsOf = (ticket: Pick<Ticket, 'follows'>, open = false): number[] =>
  (ticket.follows ?? []).filter(item => !open || !item.closed).flatMap(item => pullNumber(item.thread) ?? [])
export const pullOf = (ticket: Pick<Ticket, 'follows'>): number | undefined => pullsOf(ticket, true).at(-1) ?? pullsOf(ticket).at(-1)
export const readPull = async (ctx: SourceContext, number: number, signal?: AbortSignal): Promise<Pull> =>
  ({ ...await ctx.commands.withSignal(signal).gitcodeApi(PullSchema, `repos/${ctx.deployment.gitcode?.repository ?? ''}/pulls/${number}`), number })
/** True when the MR is the agent's, opened from a branch in the upstream or in the configured fork. */
export const agentPull = (pr: { user: { login: string }; head?: { repo?: { full_name: string } | null } | null },
  deployment: Pick<Deployment, 'gitcode'>): boolean => {
  if (!deployment.gitcode || !sameName(pr.user.login, deployment.gitcode.login)) return false
  const repository = pr.head?.repo?.full_name ?? ''
  return sameName(repository, deployment.gitcode.repository) || (!!deployment.gitcode.fork && sameName(repository, deployment.gitcode.fork))
}
/** A branch belongs to the ticket when its last path segment is the ticket's short name, such as `agent/<name>`. */
export const ticketBranch = (ticket: Pick<Ticket, 'execution'>, ref: string): boolean =>
  !!ticket.execution?.name && ref.split('/').at(-1) === ticket.execution.name

/**
 * Validates and binds an open MR to a ticket when it is the ticket's origin MR or an agent-authored MR on the ticket's
 * branch, enforcing that one MR binds to at most one open ticket.
 */
export function claimPull(ctx: SourceContext, ticketId: string, pr: Pull): string | undefined {
  const ticket = ctx.tickets.get(ticketId)
  if (!ticket || !liveTicket(ticket)) return 'Ticket ended because its MR was closed'
  const source = ctx.triggers.get(ticket.origin.triggerId)
  const started = source?.source === SOURCE && source.meta.isPr === true && source.meta.number === pr.number
  const opened = agentPull(pr, ctx.deployment) && ticketBranch(ticket, pr.head.ref)
  if (!started && !opened) return `MR does not belong to this ticket: use the source MR or one by ${ctx.deployment.gitcode?.login ?? 'the agent'} from a branch whose last path segment is DSH_SUPERAGENT_NAME; omit pr_number when no MR exists`
  const owner = ctx.tickets.open().find(item => pullsOf(item, true).includes(pr.number))
  if (owner && owner.id !== ticketId) return 'MR already belongs to another active ticket'
  const follow = ticket.follows?.find(item => item.thread === `${SOURCE}:mr:${pr.number}`)
  if (pr.state === 'open' && (!follow || follow.closed || (opened && !follow.own))) bind(ctx, ticketId, pr, opened)
  return undefined
}
/** Reconciles a polled MR's open/merged/closed state with any bound or branch-matching ticket. */
export async function observePull(ctx: SourceContext, pr: Pull): Promise<boolean> {
  const ended = pr.state === 'closed' || !!pr.merged_at || pr.merged === true
  if (ended) closePull(ctx, pr)
  else {
    const candidates = agentPull(pr, ctx.deployment) ? ctx.tickets.open().filter(ticket => ticketBranch(ticket, pr.head.ref)) : []
    const ticket = candidates.length === 1 ? candidates[0]! : undefined
    const reopened = ticket?.follows?.some(item => item.thread === `${SOURCE}:mr:${pr.number}` && item.closed)
    if (ticket && (reopened || pullsOf(ticket, true).every(number => number === pr.number))) claimPull(ctx, ticket.id, pr)
  }
  return ended
}
function bind(ctx: SourceContext, ticketId: string, pr: Pull, own: boolean): void {
  ctx.atomic(() => {
    ctx.tickets.bindThread(ticketId, { source: SOURCE, id: threadId('mr', pr.number) }, own)
    ctx.threads.patch(`gitcode:mr:${pr.number}`, { number: pr.number, isPr: true, url: pr.html_url, prAuthor: pr.user.login })
  })
}
/** Reports a merged or closed MR once to the open tickets that follow it; the core decides their end. */
function closePull(ctx: SourceContext, pr: Pull): void {
  if (!ctx.tickets.open().some(ticket => pullsOf(ticket, true).includes(pr.number))) return
  const at = pr.merged_at || pr.closed_at || new Date().toISOString()
  const merged = !!pr.merged_at || pr.merged === true
  ctx.tickets.threadClosed({ source: SOURCE, id: threadId('mr', pr.number) }, merged ? 'merged' : 'closed', at)
}
/**
 * Builds idempotent outbound notices for conversations outside GitCode when a ticket ends with its MR; GitCode
 * timelines already show the merge or closure, so GitCode channels are skipped.
 */
export function pullEndNotices(ticket: Ticket, request: string, repository: string): OutboundMessage[] {
  const outcome = ticket.ended?.outcome
  const follows = (ticket.follows ?? []).filter(item => item.closed && pullNumber(item.thread) !== undefined)
  const latest = (items: Follow[]) => items.sort((a, b) => b.closed!.at.localeCompare(a.closed!.at))[0]
  const follow = latest(follows.filter(item => item.own)) ?? latest(follows)
  if ((outcome !== 'merged' && outcome !== 'closed') || !follow) return []
  const number = pullNumber(follow.thread)!
  const url = gitcodePage(repository, 'mr', number)
  const chinese = /\p{Script=Han}/u.test(request) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(request)
  const text = chinese
    ? outcome === 'merged' ? `[MR #${number}](${url}) 已合并。` : `[MR #${number}](${url}) 已关闭，未合并。`
    : outcome === 'merged' ? `[MR #${number}](${url}) has merged.` : `[MR #${number}](${url}) was closed without merging.`
  return ticket.channels.filter(channel => channel.source !== SOURCE).map(channel => ({
    id: key('gitcode-pr-terminal', String(number), channel.source, JSON.stringify(channel.address), outcome), channel, text, kind: 'notice', ticketId: ticket.id }))
}
