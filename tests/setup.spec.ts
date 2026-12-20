import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { Setup } from '../src/app/setup.ts'
import { credentialHelper, workerGitConfig } from '../src/infra/environment.ts'
import { SettingsSchema } from '../src/policy.ts'
import { testMachine } from './fixtures/deployment.ts'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'setup-gitcode-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** A subprocess runtime that answers each argv with a canned stdout line. */
function subprocess(answers: Record<string, string>): SubprocessRuntime {
  return { spawn: vi.fn((spec: { argv: readonly string[] }) => {
    const argv = [...spec.argv]
    while (argv[0] === 'env' || /^[A-Z_]+=/.test(argv[0] ?? '')) argv.shift()
    const text = answers[argv.join(' ')] ?? ''
    const reader = { readFrom: () => ({ text, nextOffset: text.length, lossy: false }) }
    return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: reader, stderr: reader } }
  }) } as unknown as SubprocessRuntime
}

it('starts a deployment whose only Source is GitCode', async () => {
  const cli = join(dir, 'bin', 'gitcode')
  mkdirSync(join(dir, 'bin'))
  writeFileSync(cli, '#!/bin/sh\n', { mode: 0o755 }); chmodSync(cli, 0o755)
  const gitconfig = workerGitConfig(dir)
  const answers = {
    [`${cli} api user`]: '{"login":"agent","id":"u1","email":"u1.agent@noreply.gitcode.com"}',
    [`${cli} api repos/acme/widgets`]: '{"full_name":"acme/widgets","default_branch":"main"}',
    [`git config -z --show-origin --get-all credential.https://gitcode.com.helper`]: `file:${gitconfig}\0${credentialHelper(cli)}\0`,
  }
  const context = { subprocess: subprocess(answers), logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } } as unknown as Context
  const setup = new Setup({ context, machine: testMachine({ stateDir: dir }), lifetime: new AbortController().signal, restart: vi.fn() })
  const settings = SettingsSchema.parse({ sources: { gitcode: { enabled: true, config: { repository: 'acme/widgets', fork: '', cli } } } })
  await expect(setup.run(settings)).resolves.toBe(true)
  expect(setup.configured()).toBe(true)
  expect(setup.deployment.github).toBeUndefined()
  expect(setup.deployment.gitcode).toMatchObject({ repository: 'acme/widgets', login: 'agent' })
  expect(setup.sourceProblem('gitcode')).toBeUndefined()
})
