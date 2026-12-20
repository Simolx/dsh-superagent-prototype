import { expect, it, vi } from 'vitest'
import type { SourceContext } from '../src/sources/host.ts'
import type { Ticket } from '../src/core/index.ts'
import { agentPull, observePull, readPull, type Pull } from '../src/sources/gitcode-pull.ts'
import { testDeployment } from './fixtures/deployment.ts'

const pull = (overrides: Partial<Pull> = {}): Pull => ({ number: 4, state: 'open', html_url: 'https://gitcode.com/acme/widgets/merge_requests/4',
  user: { login: 'agent' }, head: { ref: 'agent/fix', sha: 'abc', repo: { full_name: 'agent/widgets' } }, ...overrides })
const deployment = testDeployment({ github: undefined, gitcode: { repository: 'acme/widgets', fork: 'agent/widgets', cli: '/bin/gitcode', login: 'agent', noreply: '' } })

it('accepts an MR whose head repo is the configured fork and rejects another fork', () => {
  expect(agentPull(pull(), deployment)).toBe(true)
  expect(agentPull(pull({ head: { ref: 'agent/fix', sha: 'abc', repo: { full_name: 'intruder/widgets' } } }), deployment)).toBe(false)
  expect(agentPull(pull({ user: { login: 'someone' } }), deployment)).toBe(false)
})

it('reads an MR from the scoped repository path', async () => {
  const gitcodeApi = vi.fn(async (schema: { parse(value: unknown): unknown }) => schema.parse(pull()))
  const ctx = { deployment, commands: { withSignal: () => ({ gitcodeApi }) } } as unknown as SourceContext
  await expect(readPull(ctx, 4)).resolves.toMatchObject({ number: 4 })
  expect(gitcodeApi).toHaveBeenCalledWith(expect.anything(), 'repos/acme/widgets/pulls/4')
})

it('reports a merged MR once to the following ticket', async () => {
  const ticket = { id: 't1', follows: [{ thread: 'gitcode:mr:4', own: true }], open: true } as unknown as Ticket
  const ctx = { deployment, commands: {}, tickets: { get: () => ticket, open: () => [ticket], threadClosed: vi.fn(), bindThread: vi.fn() },
    threads: { patch: vi.fn(), describe: vi.fn() }, atomic: (work: () => unknown) => work(), triggers: { get: () => undefined } } as unknown as SourceContext
  await expect(observePull(ctx, pull({ state: 'closed', merged_at: '2026-12-10T00:00:00Z' }))).resolves.toBe(true)
  expect(ctx.tickets.threadClosed).toHaveBeenCalledWith({ source: 'gitcode', id: 'mr:4' }, 'merged', '2026-12-10T00:00:00Z')
})
