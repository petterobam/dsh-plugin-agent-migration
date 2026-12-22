import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentMigrationProjectResult,
  AgentMigrationReport,
  AgentMigrationResultStatus,
  AgentMigrationScan,
  AgentMigrationWorkspaceResult,
  AgentProviderAvailability,
  AgentProviderId,
  AgentProviderScan,
  AgentSessionView,
  AgentWorkspaceRepairReport,
} from '../contracts.ts'
import {
  AgentMigrationServiceUnavailableError,
  migrateAgentSessions,
  repairWorkspaceMemberships,
  scanAgentSources,
} from './api.ts'

interface ProviderSelection {
  readonly sessions: Set<string>
  readonly projects: Set<string>
}

type SelectionMap = Partial<Record<AgentProviderId, ProviderSelection>>

interface AgentMigrationViewProps {
  readonly refreshSessions: () => Promise<void>
}

function dateLabel(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function availabilityLabel(value: AgentProviderAvailability): string {
  switch (value) {
    case 'ready':
      return '已识别'
    case 'no-data':
      return '暂无可迁移数据'
    case 'not-installed':
      return '未检测到'
    case 'unavailable':
      return '读取失败'
  }
}

function sessionStateLabel(session: AgentSessionView): string {
  if (!session.migratable) return '不可迁移'
  if (session.migrated === 'existing') return '已迁移'
  if (session.migrated === 'unavailable') return '状态不可用'
  return '待迁移'
}

function resultStatusLabel(status: AgentMigrationResultStatus): string {
  switch (status) {
    case 'created':
      return '已新增'
    case 'updated':
      return '已更新'
    case 'unchanged':
      return '无变化'
    case 'would-create':
      return '将新增'
    case 'would-update':
      return '将更新'
    case 'empty-source':
      return '无有效内容'
    case 'missing-cwd':
      return '目录不存在'
    case 'live-session':
      return '运行中跳过'
    case 'invalid':
      return '数据无效'
    case 'failed':
      return '失败'
  }
}

function projectStatusLabel(status: AgentMigrationProjectResult['status']): string {
  switch (status) {
    case 'created':
      return '已新增工作区'
    case 'existing':
      return '工作区已存在'
    case 'mixed':
      return '部分新增'
    case 'would-create':
      return '将新增工作区'
    case 'missing-cwd':
      return '目录不存在'
    case 'failed':
      return '失败'
  }
}

function workspaceStatusLabel(status: AgentMigrationWorkspaceResult['status']): string {
  switch (status) {
    case 'created':
      return '已登记'
    case 'existing':
      return '已有'
    case 'would-create':
      return '将登记'
    case 'missing-cwd':
      return '目录不存在'
    case 'failed':
      return '失败'
  }
}

function providerInitial(provider: AgentProviderId): string {
  switch (provider) {
    case 'codex':
      return 'C'
    case 'workbuddy':
      return 'W'
    case 'doubao-work':
      return 'D'
    case 'dsh-desktop':
      return 'DS'
  }
}

function sessionKey(session: AgentSessionView): string {
  return session.threadId
}

function defaultsForProvider(provider: AgentProviderScan): ProviderSelection {
  return {
    sessions: new Set(provider.sessions.filter((session) => session.migratable && session.migrated === 'new').map(sessionKey)),
    projects: new Set(provider.projects.map((project) => project.projectId)),
  }
}

function defaultsForScan(scan: AgentMigrationScan): SelectionMap {
  return Object.fromEntries(scan.providers.map((provider) => [provider.provider, defaultsForProvider(provider)])) as SelectionMap
}

function chooseInitialProvider(scan: AgentMigrationScan): AgentProviderId {
  return scan.providers.find((provider) => provider.availability === 'ready' && provider.counts.pendingSessions > 0)?.provider
    ?? scan.providers.find((provider) => provider.availability === 'ready')?.provider
    ?? scan.providers[0]?.provider
    ?? 'codex'
}

function groupedSessions(provider: AgentProviderScan): ReadonlyArray<{
  readonly name: string
  readonly sessions: readonly AgentSessionView[]
}> {
  const groups = new Map<string, AgentSessionView[]>()
  for (const session of provider.sessions) {
    const bucket = groups.get(session.projectName) ?? []
    bucket.push(session)
    groups.set(session.projectName, bucket)
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'zh-CN'))
    .map(([name, sessions]) => ({ name, sessions }))
}

function ProviderMark({ provider }: { readonly provider: AgentProviderId }) {
  return <span className={`dshAgentMigrationProviderMark ${provider}`} aria-hidden="true">{providerInitial(provider)}</span>
}

function StatCard({ label, value, hint }: { readonly label: string; readonly value: number; readonly hint?: string }) {
  return (
    <div className="dshAgentMigrationStat">
      <span className="dshAgentMigrationStatLabel">{label}</span>
      <strong>{value}</strong>
      {hint === undefined ? null : <span className="dshAgentMigrationStatHint">{hint}</span>}
    </div>
  )
}

export function AgentMigrationView({ refreshSessions }: AgentMigrationViewProps) {
  const [scan, setScan] = useState<AgentMigrationScan>()
  const [activeProvider, setActiveProvider] = useState<AgentProviderId>()
  const [selections, setSelections] = useState<SelectionMap>({})
  const [loading, setLoading] = useState(true)
  const [runningAction, setRunningAction] = useState<'preview' | 'migrate'>()
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [report, setReport] = useState<AgentMigrationReport>()
  const [repairReport, setRepairReport] = useState<AgentWorkspaceRepairReport>()
  const [repairing, setRepairing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  const retryTimer = useRef<ReturnType<typeof setTimeout>>()
  const retryAttempt = useRef(0)

  const refresh = useCallback(async (clearReport = true): Promise<void> => {
    if (retryTimer.current !== undefined) {
      clearTimeout(retryTimer.current)
      retryTimer.current = undefined
    }
    setLoading(true)
    setError(undefined)
    try {
      const next = await scanAgentSources()
      retryAttempt.current = 0
      setStarting(false)
      setScan(next)
      setSelections(defaultsForScan(next))
      setActiveProvider((current) => {
        if (current !== undefined && next.providers.some((provider) => provider.provider === current)) return current
        return chooseInitialProvider(next)
      })
      setConfirming(false)
      if (clearReport) setReport(undefined)
      try {
        await refreshSessions()
      } catch (cause) {
        // A sidebar refresh failure must not turn a successful scan or
        // migration into a failed operation. Keep the wording neutral because
        // this path also runs during the initial scan.
        setNotice(`会话列表刷新失败：${cause instanceof Error ? cause.message : String(cause)}。可点击下方“检查并修复”后重试。`)
      }
    } catch (cause) {
      if (cause instanceof AgentMigrationServiceUnavailableError) {
        // Buddy is still mounting the Host services. Keep the panel usable and
        // retry with backoff instead of showing a raw HTTP status.
        retryAttempt.current += 1
        setStarting(true)
        setError(undefined)
        if (retryAttempt.current <= 6) {
          const delay = Math.min(1000 * 2 ** (retryAttempt.current - 1), 8000)
          retryTimer.current = setTimeout(() => {
            retryTimer.current = undefined
            void refresh(clearReport)
          }, delay)
        }
      } else {
        setStarting(false)
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setLoading(false)
    }
  }, [refreshSessions])

  useEffect(() => {
    void refresh()
    return () => {
      if (retryTimer.current !== undefined) clearTimeout(retryTimer.current)
    }
  }, [refresh])

  const active = useMemo(
    () => scan?.providers.find((provider) => provider.provider === activeProvider)
      ?? scan?.providers.find((provider) => provider.availability === 'ready')
      ?? scan?.providers[0],
    [scan, activeProvider],
  )
  const selection = useMemo<ProviderSelection>(() => {
    if (active === undefined) return { sessions: new Set(), projects: new Set() }
    return selections[active.provider] ?? { sessions: new Set(), projects: new Set() }
  }, [active, selections])
  const groups = useMemo(() => active === undefined ? [] : groupedSessions(active), [active])
  const selectableIds = useMemo(
    () => active?.sessions.filter((session) => session.migratable).map(sessionKey) ?? [],
    [active],
  )
  const allProjectIds = useMemo(() => active?.projects.map((project) => project.projectId) ?? [], [active])
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selection.sessions.has(id))
  const allProjectsSelected = allProjectIds.length > 0 && allProjectIds.every((id) => selection.projects.has(id))
  const hasSelection = selection.sessions.size > 0 || selection.projects.size > 0
  const selectedProjectCount = selection.projects.size
  const selectedSessionCount = selection.sessions.size
  const confirmSummary = selectedProjectCount > 0 && selectedSessionCount > 0
    ? `登记 ${selectedProjectCount} 个项目工作区，并迁移 ${selectedSessionCount} 条会话`
    : selectedProjectCount > 0
      ? `只登记 ${selectedProjectCount} 个项目工作区，不迁移会话`
      : `迁移 ${selectedSessionCount} 条会话，并按需登记对应工作区`

  const updateSelection = (provider: AgentProviderId, change: (current: ProviderSelection) => ProviderSelection): void => {
    setSelections((current) => {
      const previous = current[provider] ?? { sessions: new Set(), projects: new Set() }
      return { ...current, [provider]: change(previous) }
    })
  }

  const toggleSession = (session: AgentSessionView): void => {
    if (active === undefined || !session.migratable) return
    setConfirming(false)
    updateSelection(active.provider, (current) => {
      const next = new Set(current.sessions)
      if (next.has(session.threadId)) next.delete(session.threadId)
      else next.add(session.threadId)
      return { ...current, sessions: next }
    })
  }

  const toggleAllSessions = (): void => {
    if (active === undefined) return
    setConfirming(false)
    updateSelection(active.provider, (current) => ({
      ...current,
      sessions: allSelected ? new Set() : new Set(selectableIds),
    }))
  }

  const toggleProject = (projectId: string): void => {
    if (active === undefined) return
    setConfirming(false)
    updateSelection(active.provider, (current) => {
      const next = new Set(current.projects)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      return { ...current, projects: next }
    })
  }

  const toggleAllProjects = (): void => {
    if (active === undefined) return
    setConfirming(false)
    updateSelection(active.provider, (current) => ({
      ...current,
      projects: allProjectsSelected ? new Set() : new Set(allProjectIds),
    }))
  }

  const selectProvider = (provider: AgentProviderId): void => {
    setActiveProvider(provider)
    setReport(undefined)
    setError(undefined)
    setConfirming(false)
  }

  const execute = async (dryRun: boolean): Promise<void> => {
    if (active === undefined || !hasSelection) return
    setRunningAction(dryRun ? 'preview' : 'migrate')
    setError(undefined)
    setNotice(undefined)
    setConfirming(false)
    try {
      const next = await migrateAgentSessions({
        provider: active.provider,
        dryRun,
        threadIds: [...selection.sessions],
        projectIds: [...selection.projects],
      })
      setReport(next)
      if (!dryRun) {
        try {
          await refresh(false)
        } catch (cause) {
          setNotice(`迁移已完成，但会话列表刷新失败：${cause instanceof Error ? cause.message : String(cause)}。可点击下方“检查并修复”后重试。`)
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRunningAction(undefined)
    }
  }

  const repair = async (): Promise<void> => {
    setRepairing(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await repairWorkspaceMemberships()
      setRepairReport(next)
      setNotice(next.summary.join(' '))
      await refresh(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRepairing(false)
    }
  }

  const requestRun = (dryRun: boolean): void => {
    if (active === undefined || !hasSelection) return
    if (dryRun) {
      void execute(true)
      return
    }
    setError(undefined)
    setConfirming(true)
  }

  return (
    <section className="dshAgentMigration" aria-label="Agent 迁移管理">
      <header className="dshAgentMigrationHero">
        <div className="dshAgentMigrationHeroTop">
          <div>
            <p className="dshAgentMigrationKicker">官方工具 · 本地只读迁移</p>
            <h1>Agent 迁移管理</h1>
            <p className="dshAgentMigrationLead">
              只读扫描本机 Codex、WorkBuddy、豆包工作与原生 DSH Desktop，将未归档项目和会话迁移到当前有风 Buddy。目标目录使用应用导出的 <code>DSH_HOME</code>，兼容正式版、Beta 版和自定义 home。
            </p>
          </div>
          <button
            className="dshAgentMigrationRefresh"
            type="button"
            onClick={() => void refresh()}
            disabled={loading || runningAction !== undefined}
          >
            {loading ? '扫描中…' : '重新扫描'}
          </button>
        </div>
        <div className="dshAgentMigrationHeroMeta">
          <span className="dshAgentMigrationPill">本地处理 · 不上传会话内容</span>
          <span className="dshAgentMigrationTargetMeta">
            {scan?.appHomeVariable ?? 'DSH_HOME'} <code>{scan?.targetHome ?? '读取中…'}</code>
          </span>
        </div>
      </header>

      <div className="dshAgentMigrationBody">
        {starting ? (
          <div className="dshAgentMigrationStarting" role="status">
            <strong>迁移服务正在启动</strong>
            <span>Buddy 正在挂载会话与工作区服务，面板会自动重试，无需重启应用。</span>
            <button type="button" onClick={() => void refresh()}>立即重试</button>
          </div>
        ) : null}

        {error === undefined ? null : (
          <div className="dshAgentMigrationError" role="alert">
            <strong>操作没有完成</strong>
            <span>{error}</span>
          </div>
        )}

        {notice === undefined ? null : (
          <div className="dshAgentMigrationNotice" role="status">
            <strong>提示</strong>
            <span>{notice}</span>
          </div>
        )}

        <section className="dshAgentMigrationCard dshAgentMigrationRepair" aria-label="会话列表自检">
          <div className="dshAgentMigrationCardHead">
            <div>
              <h2>会话列表自检</h2>
              <p>如果“我的会话”出现重复归属、加载失败或重启后仍不显示，可先执行一次归属修复。修复只调整本地工作区索引，不修改会话正文。</p>
            </div>
            <button
              className="dshAgentMigrationSecondaryButton"
              type="button"
              onClick={() => void repair()}
              disabled={repairing || runningAction !== undefined}
            >
              {repairing ? '检查并修复中…' : '检查并修复'}
            </button>
          </div>
          {repairReport === undefined ? null : (
            <div className="dshAgentMigrationRepairResult">
              <span>检查 {repairReport.scannedSessions} 条 · 重复 {repairReport.duplicateSessions} 条 · 修复 {repairReport.repairedSessions} 条</span>
              <code title={repairReport.workspaceStatePath}>{repairReport.workspaceStatePath}</code>
              {repairReport.errors.length === 0 ? null : <small>{repairReport.errors.join('；')}</small>}
            </div>
          )}
        </section>

        {scan === undefined ? (
          <div className="dshAgentMigrationEmpty">{loading ? '正在读取本机 Agent 数据并检查 Buddy 已有会话…' : '尚未获得扫描结果。'}</div>
        ) : (
          <>
            <nav className="dshAgentMigrationProviders" role="tablist" aria-label="选择 Agent 平台">
              {scan.providers.map((provider) => (
                <button
                  key={provider.provider}
                  type="button"
                  role="tab"
                  aria-selected={provider.provider === active?.provider}
                  className={`dshAgentMigrationProvider${provider.provider === active?.provider ? ' active' : ''}`}
                  onClick={() => selectProvider(provider.provider)}
                >
                  <span className="dshAgentMigrationProviderHead">
                    <span className="dshAgentMigrationProviderName">
                      <ProviderMark provider={provider.provider} />
                      {provider.providerLabel}
                    </span>
                    <span className={`dshAgentMigrationAvailability ${provider.availability}`}>
                      {availabilityLabel(provider.availability)}
                    </span>
                  </span>
                  <span className="dshAgentMigrationProviderStatus" title={provider.statusMessage}>{provider.statusMessage}</span>
                  <span className="dshAgentMigrationProviderCounts">
                    {provider.counts.projects} 个项目 · {provider.counts.pendingSessions} 条待迁移 · {provider.counts.migratedSessions} 条已迁移
                  </span>
                </button>
              ))}
            </nav>

            {active === undefined ? null : (
              <>
                <section className="dshAgentMigrationOverview" aria-label={`${active.providerLabel} 迁移概览`}>
                  <div className="dshAgentMigrationOverviewHead">
                    <div className="dshAgentMigrationOverviewCopy">
                      <div className="dshAgentMigrationSectionHeading">
                        <h2>{active.providerLabel}</h2>
                        <span className={`dshAgentMigrationAvailability ${active.availability}`}>{availabilityLabel(active.availability)}</span>
                      </div>
                      <p>{active.description}</p>
                      <p className="dshAgentMigrationCriterion">迁移口径：{active.criterion}</p>
                    </div>
                    <div className="dshAgentMigrationStats">
                      <StatCard label="项目" value={active.counts.projects} />
                      <StatCard label="未归档会话" value={active.counts.unarchivedSessions} />
                      <StatCard label="待迁移" value={active.counts.pendingSessions} hint={`可迁移 ${active.counts.migratableSessions} 条`} />
                      <StatCard label="已迁移" value={active.counts.migratedSessions} />
                      <StatCard label="运行中" value={active.counts.runningSessions} />
                      <StatCard
                        label="不可迁移"
                        value={active.counts.skippedSessions}
                        hint={active.unsupportedSessions.length > 0 ? `云端提示 ${active.unsupportedSessions.length} 条` : '未纳入迁移'}
                      />
                    </div>
                  </div>

                  <div className="dshAgentMigrationPaths">
                    <div className="dshAgentMigrationPathBlock">
                      <span>来源目录</span>
                      <code title={active.sourceHome}>{active.sourceHome}</code>
                    </div>
                    <div className="dshAgentMigrationPathBlock">
                      <span>目标目录</span>
                      <code title={scan.targetHome}>{scan.targetHome}</code>
                      <small>使用当前应用导出的 {scan.appHomeVariable} 变量</small>
                    </div>
                  </div>

                  {active.notice === undefined ? null : (
                    <div className="dshAgentMigrationNotice">
                      <strong>平台说明</strong>
                      <span>{active.notice}</span>
                    </div>
                  )}
                </section>

                <div className="dshAgentMigrationActions">
                  <div className="dshAgentMigrationSelectionTools">
                    <button type="button" onClick={toggleAllSessions} disabled={selectableIds.length === 0 || runningAction !== undefined}>
                      {allSelected ? '取消全部会话' : `全选可迁移会话（${selectableIds.length}）`}
                    </button>
                    <button type="button" onClick={toggleAllProjects} disabled={allProjectIds.length === 0 || runningAction !== undefined}>
                      {allProjectsSelected ? '取消全部项目' : `全选项目（${allProjectIds.length}）`}
                    </button>
                  </div>
                  <div className="dshAgentMigrationActionSummary">
                    已选 <strong>{selection.projects.size}</strong> 个项目、<strong>{selection.sessions.size}</strong> 条会话
                  </div>
                  <div className="dshAgentMigrationActionButtons">
                    <button
                      className="dshAgentMigrationSecondaryButton"
                      type="button"
                      onClick={() => requestRun(true)}
                      disabled={!hasSelection || loading || runningAction !== undefined}
                    >
                      {runningAction === 'preview' ? '预览中…' : '预览迁移'}
                    </button>
                    <button
                      className="dshAgentMigrationPrimaryButton"
                      type="button"
                      onClick={() => requestRun(false)}
                      disabled={!hasSelection || loading || runningAction !== undefined}
                    >
                      {runningAction === 'migrate' ? '迁移中…' : '开始迁移'}
                    </button>
                  </div>
                </div>

                {confirming ? (
                  <section
                    className="dshAgentMigrationConfirm"
                    role="alertdialog"
                    aria-labelledby="dsh-agent-migration-confirm-title"
                    aria-describedby="dsh-agent-migration-confirm-description"
                  >
                    <div>
                      <h2 id="dsh-agent-migration-confirm-title">确认迁移到当前有风 Buddy</h2>
                      <p id="dsh-agent-migration-confirm-description">
                        即将从 <strong>{active.providerLabel}</strong> {confirmSummary}。来源数据保持只读，Buddy 中已有副本不会被删除。
                      </p>
                      <p className="dshAgentMigrationConfirmHint">
                        迁移完成后会自动刷新 Buddy 会话列表，无需重启；来源数据始终保持只读。
                      </p>
                    </div>
                    <div className="dshAgentMigrationConfirmButtons">
                      <button
                        className="dshAgentMigrationSecondaryButton"
                        type="button"
                        onClick={() => setConfirming(false)}
                      >
                        返回检查
                      </button>
                      <button
                        className="dshAgentMigrationPrimaryButton"
                        type="button"
                        onClick={() => void execute(false)}
                        disabled={runningAction !== undefined}
                      >
                        确认并开始迁移
                      </button>
                    </div>
                  </section>
                ) : null}

                {active.projects.length === 0 ? null : (
                  <section className="dshAgentMigrationCard" aria-label="项目与工作区">
                    <div className="dshAgentMigrationCardHead">
                      <div>
                        <h2>项目与工作区</h2>
                        <p>项目根目录会登记为 Buddy 工作区；已有工作区直接复用，不会改名。</p>
                      </div>
                      <span className="dshAgentMigrationInlineCount">{active.projects.length} 个项目</span>
                    </div>
                    <div className="dshAgentMigrationProjectList">
                      {active.projects.map((project) => (
                        <label className="dshAgentMigrationProject" key={project.projectId}>
                          <input
                            type="checkbox"
                            checked={selection.projects.has(project.projectId)}
                            onChange={() => toggleProject(project.projectId)}
                            disabled={runningAction !== undefined}
                          />
                          <span className="dshAgentMigrationProjectBody">
                            <span className="dshAgentMigrationProjectTitle">
                              <strong>{project.name}</strong>
                              <span className="dshAgentMigrationTinyBadge">
                                {project.existingWorkspaces > 0
                                  ? `已有 ${project.existingWorkspaces}/${project.roots.length} 个工作区`
                                  : '待登记工作区'}
                              </span>
                              <span className="dshAgentMigrationTinyBadge muted">{project.sessionCount} 条会话</span>
                            </span>
                            {project.roots.length === 0 ? (
                              <span className="dshAgentMigrationProjectRoot missing">没有记录项目根目录</span>
                            ) : project.roots.map((root) => (
                              <code className="dshAgentMigrationProjectRoot" title={root} key={root}>{root}</code>
                            ))}
                          </span>
                        </label>
                      ))}
                    </div>
                  </section>
                )}

                <section className="dshAgentMigrationCard" aria-label="未归档会话">
                  <div className="dshAgentMigrationCardHead">
                    <div>
                      <h2>未归档会话</h2>
                      <p>可按项目勾选要迁移的会话。不可迁移的会话会明确显示原因，不会静默跳过。</p>
                    </div>
                    <span className="dshAgentMigrationInlineCount">
                      {active.sessions.length} 条会话
                    </span>
                  </div>
                  {active.sessions.length === 0 ? (
                    <div className="dshAgentMigrationEmpty">
                      {active.availability === 'ready'
                        ? '当前没有符合口径的未归档会话。'
                        : active.statusMessage}
                    </div>
                  ) : (
                    <div className="dshAgentMigrationGroups">
                      {groups.map((group) => (
                        <div className="dshAgentMigrationGroup" key={group.name}>
                          <div className="dshAgentMigrationGroupHead">
                            <strong>{group.name}</strong>
                            <span>{group.sessions.length} 条</span>
                          </div>
                          {group.sessions.map((session) => (
                            <label
                              className={`dshAgentMigrationSession${session.migratable ? '' : ' disabled'}`}
                              key={session.threadId}
                            >
                              <input
                                type="checkbox"
                                checked={selectedSession(selection, session)}
                                onChange={() => toggleSession(session)}
                                disabled={!session.migratable || runningAction !== undefined}
                              />
                              <span className="dshAgentMigrationSessionBody">
                                <span className="dshAgentMigrationSessionTitleRow">
                                  <strong className="dshAgentMigrationTitle" title={session.title}>{session.title}</strong>
                                  <span className={`dshAgentMigrationBadge${session.migrated === 'new' && session.migratable ? ' new' : ''}${!session.migratable ? ' skipped' : ''}`}>
                                    {sessionStateLabel(session)}
                                  </span>
                                  {session.running ? <span className="dshAgentMigrationBadge running">运行中 · {session.runningTurns}</span> : null}
                                </span>
                                <span className="dshAgentMigrationPath" title={session.cwd}>{session.cwd || '未关联项目目录'}</span>
                                {session.skipReason === undefined ? null : (
                                  <span className="dshAgentMigrationReason">{session.skipReason}</span>
                                )}
                              </span>
                              <span className="dshAgentMigrationSessionMeta">
                                <span>{dateLabel(session.updatedAtMs)}</span>
                                {session.model === undefined ? null : <span title={session.model}>{session.model}</span>}
                              </span>
                            </label>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {active.unsupportedSessions.length === 0 ? null : (
                  <section className="dshAgentMigrationCard dshAgentMigrationUnsupported" aria-label="云端会话提示">
                    <div className="dshAgentMigrationCardHead">
                      <div>
                        <h2>仅在云端，暂不能离线迁移</h2>
                        <p>这些会话没有可读取的本地正文。工具会保留提示，不会把空会话伪装成迁移成功。</p>
                      </div>
                      <span className="dshAgentMigrationInlineCount">{active.unsupportedSessions.length} 条</span>
                    </div>
                    <div className="dshAgentMigrationUnsupportedList">
                      {active.unsupportedSessions.map((session) => (
                        <div className="dshAgentMigrationUnsupportedRow" key={session.threadId}>
                          <strong>{session.title}</strong>
                          <span>{session.reason}</span>
                          {session.cwd === undefined ? null : <code title={session.cwd}>{session.cwd}</code>}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {active.droppedSessions.length === 0 ? null : (
                  <section className="dshAgentMigrationCard dshAgentMigrationDropped" aria-label="口径外会话提示">
                    <div className="dshAgentMigrationCardHead">
                      <div>
                        <h2>之前已迁移、当前不在口径内</h2>
                        <p>Buddy 中已有副本不会被删除；这里仅提示来源侧已归档、删除或暂时不可见的会话。</p>
                      </div>
                      <span className="dshAgentMigrationInlineCount">{active.droppedSessions.length} 条</span>
                    </div>
                    <div className="dshAgentMigrationDroppedList">
                      {active.droppedSessions.map((session) => (
                        <div className="dshAgentMigrationDroppedRow" key={session.threadId}>
                          <strong>{session.title}</strong>
                          <code>{session.migratedSessionId}</code>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {report === undefined || report.provider !== active.provider ? null : (
                  <section className="dshAgentMigrationReport" aria-live="polite">
                    <div className="dshAgentMigrationReportHead">
                      <div>
                        <p className="dshAgentMigrationReportKicker">{report.providerLabel} · {report.dryRun ? '预览结果' : '迁移结果'}</p>
                        <h2>{report.dryRun ? '目前会发生的变更' : '迁移已经完成'}</h2>
                      </div>
                      <span className="dshAgentMigrationReportBadge">
                        {report.dryRun ? '未写入' : '列表已刷新'}
                      </span>
                    </div>
                    <div className="dshAgentMigrationReportStats">
                      <StatCard label="新增" value={report.counts.created} />
                      <StatCard label="更新" value={report.counts.updated} />
                      <StatCard label="无变化" value={report.counts.unchanged} />
                      <StatCard label="跳过" value={report.counts.skipped} />
                      <StatCard label="失败" value={report.counts.failed} />
                    </div>
                    <ul className="dshAgentMigrationSummaryList">
                      {report.summary.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                    {report.projectResults.length === 0 && report.results.length === 0 ? null : (
                      <div className="dshAgentMigrationReportDetails">
                        {report.projectResults.length === 0 ? null : (
                          <div>
                            <h3>项目与工作区</h3>
                            {report.projectResults.map((project) => (
                              <div className="dshAgentMigrationResultRow" key={`project-${project.projectId}`}>
                                <span className={`dshAgentMigrationResultStatus ${project.status}`}>{projectStatusLabel(project.status)}</span>
                                <strong>{project.title}</strong>
                                <span className="dshAgentMigrationResultMeta">
                                  {project.workspaces.map((workspace) => `${workspaceStatusLabel(workspace.status)}：${workspace.path}`).join('；') || project.error || '没有登记根目录'}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {report.results.length === 0 ? null : (
                          <div>
                            <h3>会话明细</h3>
                            {report.results.map((result) => (
                              <div className="dshAgentMigrationResultRow" key={result.threadId}>
                                <span className={`dshAgentMigrationResultStatus ${result.status}`}>{resultStatusLabel(result.status)}</span>
                                <strong title={result.title}>{result.title}</strong>
                                <span className="dshAgentMigrationResultMeta">
                                  {result.error ?? (result.events === undefined ? result.migrationSessionId : `${result.events} 个事件 · ${result.migrationSessionId}`)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}

function selectedSession(selection: ProviderSelection, session: AgentSessionView): boolean {
  return session.migratable && selection.sessions.has(session.threadId)
}
