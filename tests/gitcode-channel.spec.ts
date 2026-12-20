import { expect, it, vi } from 'vitest'
import { CliError, type Commands } from '../src/infra/commands.ts'
import { gitcodeLink, sendGitcode } from '../src/sources/gitcode-channel.ts'
import { testDeployment } from './fixtures/deployment.ts'

const deployment = testDeployment({ github: undefined, gitcode: { repository: 'acme/widgets', fork: '', cli: '/bin/gitcode', login: 'agent', noreply: '' } })
const commands = (api: unknown, run: unknown = vi.fn()) => ({ deployment, gitcodeApi: vi.fn(), gitcode: vi.fn(), run }) as unknown as Commands & {
  gitcodeApi: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn>
}
const message = (address: Record<string, string>, text = 'hello') => ({ id: 'm1', kind: 'reply' as const,
  channel: { source: 'gitcode', thread: 'issue:3', address }, text })

it('replies to an issue comment with a deduplication marker', async () => {
  const api = commands(undefined)
  api.gitcodeApi.mockResolvedValueOnce([]).mockResolvedValueOnce({})
  await sendGitcode({ commands: api }, message({ kind: 'issue', number: '3' }))
  expect(api.gitcodeApi).toHaveBeenLastCalledWith(expect.anything(), 'repos/acme/widgets/issues/3/comments', '--method', 'POST', '-f',
    expect.stringContaining('dsh-superagent:m1'))
})

it('replies inside an inline discussion', async () => {
  const api = commands(undefined)
  api.gitcodeApi.mockResolvedValue([{ id: 1, discussion_id: 'disc', comment_type: 'diff_comment', body: 'root', user: { login: 'bob' }, reply: [] }])
  api.run.mockResolvedValue('{}')
  await sendGitcode({ commands: api }, message({ kind: 'mr', number: '4', discussion: 'disc' }))
  expect(api.run).toHaveBeenCalledWith('/bin/gitcode', expect.arrayContaining(['pr', 'reply', '4', '--discussion', 'disc', '-R', 'acme/widgets', '--body']))
})

it('comments on an MR in the configured repository', async () => {
  const api = commands(undefined)
  api.gitcodeApi.mockResolvedValue([])
  api.run.mockResolvedValue('{}')
  await sendGitcode({ commands: api }, message({ kind: 'mr', number: '4' }))
  expect(api.run).toHaveBeenCalledWith('/bin/gitcode', expect.arrayContaining(['pr', 'comment', '4', '-R', 'acme/widgets', '--body']))
})

it('treats a deleted target as gone and a permission failure as retryable', async () => {
  const missing = commands(undefined)
  missing.gitcodeApi.mockRejectedValue(new CliError('not found', 404))
  await expect(sendGitcode({ commands: missing }, message({ kind: 'issue', number: '3' }))).resolves.toBe('gone')
  const forbidden = commands(undefined)
  forbidden.gitcodeApi.mockRejectedValue(new CliError('forbidden', 403))
  await expect(sendGitcode({ commands: forbidden }, message({ kind: 'issue', number: '3' }))).rejects.toThrow('forbidden')
})

it('links an MR and an inline discussion', () => {
  const links = { gitcode: { repository: 'acme/widgets', fork: '', cli: '/bin/gitcode', login: 'agent', noreply: '' } }
  expect(gitcodeLink({ kind: 'mr', number: '4' }, links)).toEqual({ url: 'https://gitcode.com/acme/widgets/merge_requests/4', label: { zh: 'GitCode MR #4', en: 'GitCode MR #4' } })
  expect(gitcodeLink({ kind: 'mr', number: '4', discussion: 'disc' }, links).label).toEqual({ zh: 'GitCode MR #4 的 review 讨论', en: 'Review discussion on GitCode MR #4' })
})
