import { expect, it, vi } from 'vitest'
import type { Commands } from '../src/infra/commands.ts'
import { gitcodeThreadContext, pullChecks, readGitcode, readRepositoryPath } from '../src/sources/gitcode-read.ts'
import { gitcodeChannel, threadId } from '../src/sources/gitcode-trigger.ts'
import { testDeployment } from './fixtures/deployment.ts'

const deployment = testDeployment({ gitcode: { repository: 'acme/widgets', fork: '', cli: '/bin/gitcode', login: 'agent', noreply: '' } })
const commands = (answers: Record<string, unknown>) => ({
  deployment,
  gitcodeApi: vi.fn(async (schema: { parse(value: unknown): unknown }, path: string) => {
    if (!(path in answers)) throw new Error(`unexpected path ${path}`)
    return schema.parse(answers[path])
  }),
  gitcode: vi.fn(),
  run: vi.fn(),
}) as unknown as Commands

const trigger = (kind: 'issue' | 'mr', number: number, meta: Record<string, unknown> = {}) => ({
  id: 't', source: 'gitcode' as const, threads: [{ source: 'gitcode', id: threadId(kind, number) }],
  actor: { source: 'gitcode', id: 'alice' }, human: true, at: '2026-12-10T00:00:00.000Z', text: '',
  channel: gitcodeChannel(kind, number), meta: { number, isPr: kind === 'mr', ...meta },
})

it('reads an Issue page with its body first', async () => {
  const api = commands({
    'repos/acme/widgets/issues/3': { number: '3', title: 'Bug', body: 'body', state: 'open', html_url: 'https://gitcode.com/acme/widgets/issues/3',
      user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z' },
    'repos/acme/widgets/issues/3/comments?per_page=100&page=1': [{ id: 9, body: 'reply', user: { login: 'bob' }, created_at: '2026-12-10T00:01:00Z',
      updated_at: '2026-12-10T00:01:00Z' }],
  })
  const page = await gitcodeThreadContext.read(api, trigger('issue', 3), 'thread', undefined, undefined) as { messages: { text: string }[] }
  expect(page.messages.map(message => message.text)).toEqual(['Bug\n\nbody', 'reply'])
})

it('reads an inline discussion using only line numbers', async () => {
  const api = commands({
    'repos/acme/widgets/pulls/4/comments?per_page=100&page=1': [
      { id: 1, discussion_id: 'disc', body: 'inline probe', user: { login: 'bob' }, created_at: '2026-12-10T00:00:00Z',
        updated_at: '2026-12-10T00:00:00Z', comment_type: 'diff_comment', diff_position: { start_new_line: 1, end_new_line: 1 },
        reply: [{ id: 2, body: 'reply probe', user: { login: 'alice' }, created_at: '2026-12-10T00:01:00Z', updated_at: '2026-12-10T00:01:00Z' }] },
    ],
  })
  const page = (await gitcodeThreadContext.read(api, trigger('mr', 4, { kind: 'inline', commentId: 1, discussion: 'disc' }), 'thread', undefined, undefined)) as { messages: { text: string; path?: string; reply_to?: string }[] }
  expect(page.messages[0]).toMatchObject({ text: 'L1-L1\n\ninline probe' })
  expect(page.messages[0]!.path).toBeUndefined()
  expect(page.messages[1]).toMatchObject({ text: 'reply probe', reply_to: '1' })
})

it('reads a repository file through the GitCode CLI', async () => {
  const api = commands({})
  const run = api.run as unknown as ReturnType<typeof vi.fn>
  ;(api.gitcode as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ default_branch: 'main' })
  run.mockResolvedValue('file body')
  await expect(readRepositoryPath(api, 'src/main.ts', 'file')).resolves.toBe('file body')
  expect(run).toHaveBeenCalledWith('/bin/gitcode', expect.arrayContaining(['repo', 'contents', 'view', 'src/main.ts', '--ref', 'main']))
})

it('reads CI runs for a commit', async () => {
  const api = commands({})
  ;(api.gitcode as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
    { name: 'Lint', status: 'completed', conclusion: 'success', created_at: '2026-12-10T00:00:00Z' },
    { name: 'CI', status: 'completed', conclusion: 'failure', created_at: '2026-12-10T01:00:00Z' },
  ])
  await expect(pullChecks(api, 'abc1234')).resolves.toEqual({ head: 'abc1234',
    checks: [{ name: 'CI', status: 'completed', conclusion: 'failure' }], statuses: [] })
})

it('names the trigger message by its number or comment id, not its page URL', () => {
  expect(gitcodeThreadContext.messageId({ ...trigger('issue', 3), url: 'https://gitcode.com/acme/widgets/issues/3?did=x' } as never)).toBe('3')
  expect(gitcodeThreadContext.messageId(trigger('mr', 4, { commentId: 9, kind: 'inline' }) as never)).toBe('9')
})

it('reads an Issue resource as a model-facing body', async () => {
  const api = commands({ 'repos/acme/widgets/issues/3': { number: '3', title: 'Bug', body: 'body', state: 'open',
    html_url: 'https://gitcode.com/acme/widgets/issues/3', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z' } })
  await expect(readGitcode(api, 'gitcode/issues/3')).resolves.toMatchObject({ number: 3, title: 'Bug' })
})
