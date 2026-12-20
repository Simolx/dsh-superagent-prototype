/** Probes repository and account CLIs, configures the worker execution environment and command shims, and tracks setup readiness. */
import type { Context } from '@deepseek-ai/cordis'
import { UserError } from '../core/index.ts'
import { SETUP_FIELDS, GithubAccountsSchema, GitcodeAccountsSchema, resolveGithub, resolveGitcode, resolveFeishuBot, workerProbe, type Deployment, type Machine } from '../deployment.ts'
import { agentVariables, applyEnvironment, verifyEnvironment, withoutDirectory, workerBin, writeEnvironment } from '../infra/environment.ts'
import type { Settings, SettingsBlock } from '../policy.ts'
import { SetupError, type SetupProblem } from '../setup.ts'

export interface SetupHost {
  readonly context: Context
  readonly machine: Machine
  readonly lifetime: AbortSignal
  restart(): void
}

const setupFields = (settings: Settings) =>
  JSON.stringify(Object.entries(SETUP_FIELDS).map(([id, keys]) => keys.map(key => settings.sources[id]?.config[key] ?? '')))
export const setupChanged = (before: Settings, after: Settings): boolean => setupFields(before) !== setupFields(after)

/**
 * Resolves the target repository, GitHub account, and optional Feishu bot by probing CLIs, then writes and applies the isolated git and shim environment used by worker processes.
 * `Runtime` runs it at startup to gate orchestration readiness, while `Settings` uses it to validate account changes, update blocked command shims, and schedule restarts.
 */
export class Setup {
  private resolved?: Deployment
  problem?: SetupProblem
  githubProblem?: SetupProblem
  gitcodeProblem?: SetupProblem
  feishuProblem?: SetupProblem
  /** PATH with the worker shim directory removed so the host's own CLI calls invoke the real binaries. */
  private readonly path: string
  /** Environment variables pointing agent subprocesses at the isolated git config and command shims. */
  private readonly variables: Record<string, string | undefined>
  private restoreEnvironment?: () => void
  constructor(private readonly host: SetupHost) {
    this.path = withoutDirectory(process.env.PATH ?? '', workerBin(host.machine.stateDir))
    this.variables = agentVariables(host.machine.stateDir)
  }
  /** Host command environment with agent git variables applied and the worker shim directory excluded from PATH. */
  get commandEnvironment(): Record<string, string | undefined> { return { ...this.variables, PATH: this.path } }
  get deployment(): Deployment {
    if (!this.resolved) throw new Error(`dsh-superagent is waiting for setup: ${this.problem?.detail ?? this.githubProblem?.detail ?? this.gitcodeProblem?.detail ?? 'setup has not run'}`)
    return this.resolved
  }
  configured(): boolean { return this.resolved !== undefined }
  /** The setup problem that keeps one Source from running, if any. */
  sourceProblem(kind: 'github' | 'gitcode' | 'feishu'): SetupProblem | undefined {
    return kind === 'github' ? this.githubProblem : kind === 'gitcode' ? this.gitcodeProblem : this.feishuProblem
  }
  /** Resolve deployment accounts and apply the worker environment, recording `SetupError` failures per Source and rethrowing unexpected errors. */
  async run(settings: Settings): Promise<boolean> {
    try {
      const resolved = await this.resolve(settings)
      if (!resolved) return false
      this.resolved = resolved
      return true
    } catch (error) {
      if (!(error instanceof SetupError)) throw error
      this.problem = error.problem
      return false
    }
  }
  /** Trigger a restart to re-run setup, refusing if setup and every Source are already healthy so running assignments are not interrupted. */
  check(): void {
    const problem = this.sourceProblem('github') ?? this.sourceProblem('gitcode') ?? this.feishuProblem
    if (this.configured() && !problem) throw new UserError('setupComplete')
    this.restart()
  }
  /** Defer the restart to the next macrotask so the current HTTP or tool caller receives its response first. */
  restart(): void { setTimeout(this.host.restart, 0) }
  /** Verify account CLIs for a modified source block before saving, ignoring setup errors belonging to other blocks. */
  async checkAccounts(block: SettingsBlock, settings: Settings): Promise<void> {
    const { machine } = this.host
    const check = block === 'source:feishu' ? resolveFeishuBot(machine, settings.sources.feishu?.config, this.probe())
      : block === 'source:gitcode' ? resolveGitcode(machine, settings.sources.gitcode?.config, this.probe())
        : resolveGithub(machine, settings.sources.github?.config, this.probe())
    await check.catch((error: unknown) => { if (!(error instanceof SetupError) || error.place === block.slice(7)) throw error })
  }
  async blockCommands(blocked: readonly string[]): Promise<void> {
    if (this.resolved) await writeEnvironment(this.resolved, blocked)
  }
  restore(): void { this.restoreEnvironment?.(); this.restoreEnvironment = undefined }
  /** Probes CLIs the way worker shells run them, using `stateDir` as `cwd` since it exists even before the repository clone is valid. */
  private probe() {
    const { context, machine, lifetime } = this.host
    return workerProbe(context.subprocess, machine.stateDir, machine.stateDir, lifetime)
  }
  private async resolve(settings: Settings): Promise<Deployment | undefined> {
    const { context, machine, lifetime } = this.host
    const probe = this.probe()
    this.githubProblem = undefined
    this.gitcodeProblem = undefined
    this.feishuProblem = undefined
    const githubConfig = GithubAccountsSchema.parse(settings.sources.github?.config ?? {})
    const gitcodeConfig = GitcodeAccountsSchema.parse(settings.sources.gitcode?.config ?? {})
    const wantsGithub = settings.sources.github !== undefined && settings.sources.github.enabled !== false
    const wantsGitcode = settings.sources.gitcode !== undefined && settings.sources.gitcode.enabled !== false
    if (!wantsGithub && !wantsGitcode) throw new SetupError('noSourceConfigured')
    const attempt = async <T>(resolve: () => Promise<T>, place: 'github' | 'gitcode'): Promise<T | undefined> => {
      try { return await resolve() }
      catch (error) {
        if (!(error instanceof SetupError)) throw error
        if (place === 'github') this.githubProblem = error.problem
        else this.gitcodeProblem = error.problem
        context.logger.warn('dsh-superagent leaves %s out: %s', place === 'github' ? 'GitHub' : 'GitCode', error.message)
        return undefined
      }
    }
    const github = wantsGithub ? await attempt(() => resolveGithub(machine, githubConfig, probe), 'github') : undefined
    const gitcode = wantsGitcode ? await attempt(() => resolveGitcode(machine, gitcodeConfig, probe), 'gitcode') : undefined
    if (!github && !gitcode) {
      this.problem = this.githubProblem ?? this.gitcodeProblem
      return undefined
    }
    const feishu = await resolveFeishuBot(machine, settings.sources.feishu?.config, probe).catch((error: unknown) => {
      if (!(error instanceof SetupError)) throw error
      this.feishuProblem = error.problem
      context.logger.warn('dsh-superagent leaves Feishu out: %s', error.message)
      return undefined
    })
    const resolved: Deployment = { ...machine, ...(github ? { github } : {}), ...(gitcode ? { gitcode } : {}), ...(feishu ? { feishu } : {}) }
    const machineProblem = (error: unknown): never => {
      if (error instanceof SetupError) throw error
      throw new SetupError('environmentFailed', { output: error instanceof Error ? error.message : String(error) })
    }
    await writeEnvironment(resolved, settings.executor.blockedCommands).catch(machineProblem)
    this.restoreEnvironment = applyEnvironment(this.variables, machine.stateDir, this.path)
    await verifyEnvironment(resolved, context.subprocess, lifetime).catch((error: unknown) => {
      this.restore()
      machineProblem(error)
    })
    return resolved
  }
}
