import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { initializeRoleModel } from '../src/app/role-models.ts'
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())); vi.restoreAllMocks() })
async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  const resolve = vi.fn(async (value: Record<string, unknown>) => value)
  const flush = vi.fn(async () => {})
  ctx.reflect.provide('llm', { resolveCallConfig: resolve })
  ctx.reflect.provide('sessionPersistence', { flush })
  const events: { type: string; data: unknown }[] = []
  let header: unknown
  const select = vi.fn((selection: ModelSelection) => { events.push({ type: 'model/selection', data: selection }) })
  const session = { requestHeader: () => header, readEvents: async () => events }
  const agent = { session, model: { current: () => undefined, select } } as unknown as Agent
  const recordHeader = (selection: ModelSelection) => { header = { header: { config: selection } } }
  return { ctx, agent, events, select, resolve, flush, recordHeader }
}
it('seeds the role model as the Session selection without saving the host default', async () => {
  const { ctx, agent, events, select, resolve, flush } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker-provider', model: 'worker-model' })
  expect(resolve).toHaveBeenCalledWith({ provider: 'worker-provider', model: 'worker-model' })
  expect(select).toHaveBeenCalledOnce()
  expect(select).toHaveBeenCalledWith({ provider: 'worker-provider', model: 'worker-model' })
  expect(events).toEqual([{ type: 'model/selection', data: { provider: 'worker-provider', model: 'worker-model' } }])
  expect(flush).toHaveBeenCalledOnce()
})
it('passes a configured reasoning effort to route validation', async () => {
  const { ctx, agent, select } = await fixture()
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'worker-model', reasoningEffort: 'high' })
  expect(select).toHaveBeenCalledWith({ provider: 'worker', model: 'worker-model', reasoningEffort: ReasoningEffortId('high') })
})
it.each(['header', 'selection'])('preserves a resumed Session with an existing %s', async kind => {
  const { ctx, agent, events, select, resolve, recordHeader } = await fixture()
  const existing = { provider: 'existing', model: 'keep' }
  if (kind === 'header') recordHeader(existing)
  else events.push({ type: 'model/selection', data: existing })
  await initializeRoleModel(ctx, agent, { provider: 'worker', model: 'new' })
  expect(resolve).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
})
it('inherits the host when unset and fails unavailable routes before recording a selection', async () => {
  const { ctx, agent, events, select, resolve } = await fixture()
  await initializeRoleModel(ctx, agent, null)
  expect(resolve).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  resolve.mockRejectedValueOnce(new Error('unknown provider'))
  await expect(initializeRoleModel(ctx, agent, { provider: 'unknown', model: 'x' })).rejects.toThrow('unknown provider')
  expect(select).not.toHaveBeenCalled()
  expect(events).toEqual([])
})
