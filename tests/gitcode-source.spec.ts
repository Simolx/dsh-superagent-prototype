import { expect, it, vi } from 'vitest'
import type { Trigger } from '../src/core/index.ts'
import type { Commands } from '../src/infra/commands.ts'
import type { SourceContext } from '../src/sources/host.ts'
import { gitcodeKind, pollRound } from '../src/sources/gitcode.ts'
import { githubKind } from '../src/sources/github.ts'
import { testDeployment } from './fixtures/deployment.ts'

const deployment = testDeployment({ github: undefined, gitcode: { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/gitcode', login: 'agent', noreply: '' } })
const config = { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/gitcode', pollSeconds: 60, failuresBeforeError: 3,
  observeIssues: false, observePulls: false, observeComments: false, observeCi: false }
const notification = (id: string, actor: string, url: string) => ({ id, type: 'mention', unread: true, html_url: url, actor: { login: actor },
  repository: { full_name: 'acme/widgets' }, created_at: '2026-12-10T00:00:00Z' })

function host(answers: Record<string, unknown>, overrides: Record<string, unknown> = {}, subscribed: unknown[] = []) {
  const state = new Map<string, unknown>()
  const commands = {
    deployment,
    withSignal() { return this },
    gitcodeApi: vi.fn(async (schema: { parse(value: unknown): unknown }, path: string) => {
      const key = Object.keys(answers).find(key => path.startsWith(key))
      if (key === undefined) throw new Error(`unexpected path ${path}`)
      return schema.parse(answers[key])
    }),
    gitcode: vi.fn(),
    run: vi.fn(),
  } as unknown as Commands
  const receive = vi.fn(async (_trigger: Trigger) => 'accepted' as const)
  const ctx = { deployment, commands, ready: Promise.resolve(), configured: () => true, config: () => ({ ...config, ...overrides }),
    receive, state: { get: (key: string) => state.get(key), set: (key: string, value: unknown) => { if (value === undefined) state.delete(key); else state.set(key, value) },
      keys: (prefix: string) => [...state.keys()].filter(key => key.startsWith(prefix)) },
    threads: { subscribed: () => subscribed, patch: vi.fn(), describe: vi.fn(), get: () => undefined },
    tickets: { open: () => [], get: () => undefined },
    triggers: { get: () => undefined }, report: vi.fn(), atomic: (work: () => unknown) => work(), notify: vi.fn() } as unknown as SourceContext
  return { ctx, receive, state }
}

it('turns one mention notification into one trigger, ignoring the agent itself', async () => {
  const { ctx, receive } = host({
    'notifications': { total: 2, list: [
      notification('n1', 'alice', 'https://gitcode.com/acme/widgets/merge_requests/4?did=disc&tid=2088'),
      notification('n2', 'agent', 'https://gitcode.com/acme/widgets/issues/1?did=disc2&tid=2089'),
    ] },
    'repos/acme/widgets/pulls/4/comments': [{ id: 2088, body: '[@alice](https://gitcode.com/alice) @agent please', user: { login: 'alice' },
      created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z', discussion_id: 'disc', comment_type: 'diff_comment',
      diff_position: { start_new_line: 1, end_new_line: 1 } }],
    'repos/acme/widgets/issues/1/comments': [{ id: 2089, body: '@agent hi', user: { login: 'agent' }, created_at: '2026-12-10T00:01:00Z',
      updated_at: '2026-12-10T00:01:00Z', discussion_id: 'disc2' }],
  })
  await pollRound(ctx)
  expect(receive).toHaveBeenCalledTimes(1)
  expect(receive.mock.calls[0]![0]).toMatchObject({ source: 'gitcode', threads: [{ source: 'gitcode', id: 'mr:4' }], addressed: 'mention' })
})

it('does not create a second trigger when the same comment arrives again', async () => {
  const { ctx, receive } = host({
    'notifications': { total: 1, list: [notification('n1', 'alice', 'https://gitcode.com/acme/widgets/issues/1?did=disc&tid=2088')] },
    'repos/acme/widgets/issues/1/comments': [{ id: 2088, body: '@agent hi', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z',
      updated_at: '2026-12-10T00:00:00Z', discussion_id: 'disc' }],
  })
  await pollRound(ctx)
  await pollRound(ctx)
  const ids = receive.mock.calls.map(([trigger]) => trigger.id)
  expect(new Set(ids).size).toBe(1)
})

it('gives a notification and a repository-stream copy of one comment the same trigger id', async () => {
  const comment = { id: 2088, body: '@agent hi', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z', discussion_id: 'disc' }
  const { ctx, receive } = host({
    'notifications': { total: 1, list: [notification('n1', 'alice', 'https://gitcode.com/acme/widgets/issues/1?did=disc&tid=2088')] },
    'repos/acme/widgets/issues/1/comments': [comment],
    'repos/acme/widgets/issues/comments': [{ ...comment, target: { issue: { number: 1 } } }],
  }, { observeComments: true })
  await pollRound(ctx)
  const ids = receive.mock.calls.map(([trigger]) => trigger.id)
  expect(new Set(ids).size).toBe(1)
})

it('marks a bot-authored notification without a comment id as automated', async () => {
  const { ctx, receive } = host({
    'notifications': { total: 1, list: [notification('n1', 'dependabot[bot]', 'https://gitcode.com/acme/widgets/issues/1')] },
  })
  await pollRound(ctx)
  expect(receive.mock.calls[0]![0]).toMatchObject({ human: false, addressed: 'mention' })
})

it('keeps a failed MR in the pending comment queue', async () => {
  const { ctx, state } = host({
    'notifications': { total: 0, list: [] },
    'repos/acme/widgets/pulls?': [{ number: '4', title: 'M', body: '', state: 'open', html_url: 'https://gitcode.com/acme/widgets/merge_requests/4',
      user: { login: 'alice' }, created_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:00:00Z' }],
  }, { observePulls: true, observeComments: true })
  await expect(pollRound(ctx)).rejects.toThrow('GitCode reads failed')
  expect(state.get('gitcode-pr-comments')).toMatchObject({ pending: [4] })
})

it('does not replay a subscribed thread history on its first poll', async () => {
  const now = Date.now()
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
  const thread = { key: 'gitcode:issue:1', ref: { source: 'gitcode', id: 'issue:1' }, createdAt: at(-90),
    lastAt: at(-60), subscriptions: [], pending: [], meta: {} }
  const { ctx, receive } = host({
    'notifications': { total: 0, list: [] },
    'repos/acme/widgets/issues/1/comments': [
      { id: 1, body: 'old', user: { login: 'alice' }, created_at: at(-75), updated_at: at(-75) },
      { id: 2, body: 'new', user: { login: 'alice' }, created_at: at(-30), updated_at: at(-30) },
    ],
  }, {}, [thread])
  await pollRound(ctx)
  expect(receive.mock.calls.map(([trigger]) => trigger.meta.commentId)).toEqual([2])
})

it('registers a GitCode kind with its own policy rows and environment', () => {
  expect(gitcodeKind.kind).toBe('gitcode')
  expect(gitcodeKind.health).toEqual(['gitcode'])
  expect(gitcodeKind.policy!.rows!({}).map(row => row.id)).toEqual(['issues', 'pulls', 'comments', 'ci'])
  expect(gitcodeKind.environment!.variables.map(variable => variable.key)).toContain('DSH_SUPERAGENT_GITCODE_REPOSITORY')
})

it('composes blank GitHub variables when the deployment has no GitHub Source', () => {
  const deployment = testDeployment({ github: undefined, gitcode: { repository: 'acme/widgets', fork: '', cli: '/bin/gitcode', login: 'agent', noreply: '' } })
  expect(githubKind.environment!.values({ deployment, config: {} as never })).toEqual({ DSH_SUPERAGENT_GITHUB_REPOSITORY: '', DSH_SUPERAGENT_GITHUB_ACCOUNT: '',
    DSH_SUPERAGENT_GITHUB_COMMIT_EMAIL: '', DSH_SUPERAGENT_GITHUB_NUMBER: '', DSH_SUPERAGENT_GITHUB_PR_HEAD: '' })
  expect(gitcodeKind.environment!.values({ deployment, config })).toMatchObject({ DSH_SUPERAGENT_GITCODE_REPOSITORY: 'acme/widgets' })
})

it('does not poll GitHub or GitCode when its deployment block is absent', async () => {
  const { ctx } = host({})
  const withoutGithub = { ...ctx, deployment: testDeployment({ github: undefined }) } as SourceContext
  await expect(pollRound(withoutGithub)).resolves.toBe(60)
})
