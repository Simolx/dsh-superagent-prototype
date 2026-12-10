import { expect, it } from 'vitest'
import { gitcodeAddress, issueTrigger, mentions, mrTrigger } from '../src/sources/gitcode-trigger.ts'

const issue = (overrides: Record<string, unknown> = {}) => ({ number: '1', title: 'I', body: '', state: 'open',
  html_url: 'https://gitcode.com/acme/widgets/issues/1', user: { login: 'alice' }, created_at: '2026-12-10T00:00:00+08:00', ...overrides })
const mr = (overrides: Record<string, unknown> = {}) => ({ ...issue(), number: '1', title: 'M',
  html_url: 'https://gitcode.com/acme/widgets/merge_requests/1', ...overrides })

it('keeps Issue and MR threads apart for the same number', () => {
  const openedIssue = issueTrigger(issue(), 'agent')
  const openedMr = mrTrigger(mr(), 'agent')
  expect(openedIssue.threads[0]).toEqual({ source: 'gitcode', id: 'issue:1' })
  expect(openedMr.threads[0]).toEqual({ source: 'gitcode', id: 'mr:1' })
  expect(openedIssue.id).not.toBe(openedMr.id)
})

it('recognizes a rendered mention link', () => {
  expect(mentions('[@agent-bot](https://gitcode.com/agent-bot) hello', 'agent-bot')).toBe(true)
  expect(mentions('@agent-bot hello', 'agent-bot')).toBe(true)
  expect(mentions('@agent-bot2 hello', 'agent-bot')).toBe(false)
})

it('does not put updated_at into an Issue body trigger id', () => {
  expect(issueTrigger(issue({ updated_at: '2026-12-10T01:00:00+08:00' }), 'agent').id)
    .toBe(issueTrigger(issue(), 'agent').id)
})

it('parses issue, MR, and discussion URLs', () => {
  expect(gitcodeAddress('https://gitcode.com/acme/widgets/issues/3', 'acme/widgets')).toEqual({ kind: 'issue', number: 3 })
  expect(gitcodeAddress('https://gitcode.com/acme/widgets/merge_requests/4?did=abc&tid=9', 'acme/widgets'))
    .toEqual({ kind: 'mr', number: 4, discussion: 'abc', comment: 9 })
  expect(gitcodeAddress('https://gitcode.com/other/repo/issues/3', 'acme/widgets')).toBeUndefined()
})
