/** GitCode outbound channel: posts Issue and MR comments and inline discussion replies under the agent account. */
import { z } from 'zod'
import type { OutboundMessage } from '../core/index.ts'
import { gitcodeOf } from '../deployment.ts'
import { CliError, validItems } from '../infra/commands.ts'
import { sameName } from '../infra/text.ts'
import { CommentSchema, type GitcodeComment } from './gitcode-trigger.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'

/** True when GitCode reports the target as permanently gone; 403 is permission loss and may be retried. */
const gone = (error: unknown): boolean => error instanceof CliError && (error.code === 404 || error.code === 410)
const hasMarker = (comments: readonly GitcodeComment[], login: string, marker: string, discussion?: string): boolean =>
  comments.some(comment => (discussion === undefined || comment.discussion_id === discussion)
    && sameName(comment.user.login, login)
    && ((comment.body ?? '').includes(marker) || JSON.stringify(comment.reply ?? []).includes(marker)))

/** Posts a reply with an embedded HTML marker so retries do not create duplicate comments. */
export async function sendGitcode(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { commands } = host
  const gitcode = gitcodeOf(commands.deployment)
  const { address } = message.channel
  const kind = address.kind === 'mr' ? 'mr' : 'issue'
  const number = Number(address.number)
  if (!number) throw new Error('Missing GitCode reply target')
  const marker = `<!-- dsh-superagent:${message.id} -->`
  const list = kind === 'issue' ? `repos/${gitcode.repository}/issues/${number}/comments` : `repos/${gitcode.repository}/pulls/${number}/comments`
  const body = `${message.text}\n\n${marker}`
  try {
    const listed = validItems(CommentSchema, z.array(z.unknown()).parse(await commands.gitcodeApi(z.array(z.unknown()), list)))
    if (hasMarker(listed, gitcode.login, marker, address.discussion)) return 'sent'
    if (address.discussion) {
      await commands.run(gitcode.cli, ['pr', 'reply', String(number), '--discussion', address.discussion, '--body', body,
        '-R', gitcode.repository, '--no-interactive', '--no-update-check'])
    } else if (kind === 'issue') {
      await commands.gitcodeApi(z.unknown(), list, '--method', 'POST', '-f', `body=${body}`)
    } else {
      await commands.run(gitcode.cli, ['pr', 'comment', String(number), '--body', body, '-R', gitcode.repository,
        '--no-interactive', '--no-update-check'])
    }
    return 'sent'
  } catch (error) {
    if (gone(error)) return 'gone'
    throw error
  }
}

export function gitcodeLink(address: Record<string, string>, links: ChannelLinks): ChannelLink {
  const number = address.number ?? ''
  const kind = address.kind === 'mr' ? 'mr' : 'issue'
  const route = kind === 'mr' ? 'merge_requests' : 'issues'
  const url = address.url ?? (links.gitcode?.repository ? `https://gitcode.com/${links.gitcode.repository}/${route}/${number}` : '')
  const name = kind === 'mr' ? 'MR' : 'Issue'
  const review = kind === 'mr' && !!address.discussion
  return { url, label: review ? { zh: `GitCode MR #${number} 的 review 讨论`, en: `Review discussion on GitCode MR #${number}` }
    : { zh: `GitCode ${name} #${number}`, en: `GitCode ${name} #${number}` } }
}
