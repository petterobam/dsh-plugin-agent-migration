import { useEffect, useMemo, useState } from 'react'
import type { AgentMigrationReport, AgentMigrationScan, AgentSessionView } from '../contracts.ts'
import { migrateAgentSessions, scanAgentSources } from './api.ts'

function dateLabel(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function stateLabel(session: AgentSessionView): string {
  if (session.migrated === 'new') return '待迁移'
  if (session.migrated === 'existing') return '已迁移'
  return '状态未知'
}

function sessionKey(session: AgentSessionView): string {
  return session.threadId
}

function selectedDefaults(scan: AgentMigrationScan): Set<string> {
  return new Set(scan.sessions.filter((session) => session.migrated === 'new').map(sessionKey))
}

function groupedSessions(scan: AgentMigrationScan): ReadonlyArray<{ readonly name: string; readonly sessions: readonly AgentSessionView[] }> {
  const groups = new Map<string, AgentSessionView[]>()
  for (const session of scan.sessions) {
    const bucket = groups.get(session.projectName) ?? []
    bucket.push(session)
    groups.set(session.projectName, bucket)
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'zh-CN'))
    .map(([name, sessions]) => ({ name, sessions }))
}

function ProviderGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
      <rect x="2.4" y="3" width="11.2" height="8.2" rx="2" />
      <path d="M5 14h6M8 11.2V14M5.2 6.3h.1M8 6.3h.1M10.8 6.3h.1" strokeLinecap="round" />
    </svg>
  )
}

export function AgentMigrationView() {
  const [scan, setScan] = useState<AgentMigrationScan>()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedProjects, setSelectedProjects] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [runningAction, setRunningAction] = useState<'preview' | 'migrate'>()
  const [error, setError] = useState<string>()
  const [report, setReport] = useState<AgentMigrationReport>()

  const refresh = async (): Promise<void> => {
    setLoading(true)
    setError(undefined)
    try {
      const next = await scanAgentSources()
      setScan(next)
      setSelected(selectedDefaults(next))
      setSelectedProjects(new Set(next.projects.map((project) => project.projectId)))
      setReport(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  const groups = useMemo(() => scan === undefined ? [] : groupedSessions(scan), [scan])
  const allIds = useMemo(() => scan?.sessions.map(sessionKey) ?? [], [scan])
  const allProjectIds = useMemo(() => scan?.projects.map((project) => project.projectId) ?? [], [scan])
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id))
  const allProjectsSelected = allProjectIds.length > 0 && allProjectIds.every((id) => selectedProjects.has(id))

  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAll = (): void => {
    setSelected(allSelected ? new Set() : new Set(allIds))
  }


  const toggleProject = (id: string): void => {
    setSelectedProjects((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllProjects = (): void => {
    setSelectedProjects(allProjectsSelected ? new Set() : new Set(allProjectIds))
  }

  const run = async (dryRun: boolean): Promise<void> => {
    if (selected.size === 0 && selectedProjects.size === 0) return
    if (!dryRun && !window.confirm(`将迁移选中的 ${selectedProjects.size} 个 Codex 项目和 ${selected.size} 条 Codex 会话到当前有风 Buddy。Codex 源数据只读，不会删除任何 Buddy 副本。继续吗？`)) return
    setRunningAction(dryRun ? 'preview' : 'migrate')
    setError(undefined)
    try {
      const next = await migrateAgentSessions({ dryRun, threadIds: [...selected], projectIds: [...selectedProjects] })
      if (!dryRun) {
        await refresh()
        setReport(next)
      } else {
        setReport(next)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRunningAction(undefined)
    }
  }

  return (
    <section className="dshAgentMigration" aria-label="三方 Agent 管理">
      <header className="dshAgentMigrationHero">
        <p className="dshAgentMigrationKicker">THIRD-PARTY AGENT IMPORT</p>
        <h1>三方 Agent 管理</h1>
        <p className="dshAgentMigrationIntro">
          将其他 Agent 中未归档的项目和交互会话迁移到当前有风 Buddy。源数据只读，迁移使用当前应用的
          <code> DSH_HOME </code>
          和实时工作区服务，不写入固定的 <code>~/.windchat</code> 路径。
        </p>
      </header>

      <div className="dshAgentMigrationBody">
        <div className="dshAgentMigrationToolbar">
          <button type="button" className="dshAgentMigrationButton" onClick={() => { void refresh() }} disabled={loading || runningAction !== undefined}>
            {loading ? '正在扫描…' : '重新扫描'}
          </button>
          <button type="button" className="dshAgentMigrationButton" onClick={() => { void run(true) }} disabled={(selected.size === 0 && selectedProjects.size === 0) || runningAction !== undefined}>
            {runningAction === 'preview' ? '正在预览…' : '预览迁移'}
          </button>
          <button type="button" className="dshAgentMigrationButton primary" onClick={() => { void run(false) }} disabled={(selected.size === 0 && selectedProjects.size === 0) || runningAction !== undefined}>
            {runningAction === 'migrate' ? '正在迁移…' : `开始迁移（${selectedProjects.size} 个项目 · ${selected.size} 条会话）`}
          </button>
          <span className="dshAgentMigrationHint">项目登记全部 Codex 根目录；会话只处理 archived=0 且 source=vscode</span>
        </div>

        {error !== undefined ? <div className="dshAgentMigrationError" role="alert">{error}</div> : null}

        {scan !== undefined ? (
          <>
            <div className="dshAgentMigrationStats">
              <div className="dshAgentMigrationStat"><strong>{scan.counts.projects}</strong><span>Codex 项目</span></div>
              <div className="dshAgentMigrationStat"><strong>{scan.counts.unarchivedSessions}</strong><span>口径内会话</span></div>
              <div className="dshAgentMigrationStat"><strong>{scan.counts.pendingSessions}</strong><span>待迁移</span></div>
              <div className="dshAgentMigrationStat"><strong>{scan.counts.migratedSessions}</strong><span>已迁移</span></div>
              <div className="dshAgentMigrationStat"><strong>{scan.counts.runningSessions}</strong><span>仍在运行</span></div>
            </div>

            <div className="dshAgentMigrationMeta">
              <div><strong>来源目录</strong><code>{scan.sourceHome}</code></div>
              <div><strong>目标 home 变量</strong><code>{scan.appHomeVariable}</code></div>
              <div><strong>固定口径</strong><code>{scan.criterion}</code></div>
            </div>

            {scan.droppedSessions.length > 0 ? (
              <div className="dshAgentMigrationNotice">
                上次记录中有 {scan.droppedSessions.length} 条会话已从「未归档且 source=vscode」集合消失，通常表示已在 Codex 中归档。
                这里只提示，不删除任何已迁移副本。
              </div>
            ) : null}


            <div className="dshAgentMigrationCard">
              <div className="dshAgentMigrationCardHead">
                <div>
                  <h2>Codex 项目与目录</h2>
                  <p>每个项目根目录登记为一个 Buddy 工作区；共享目录只登记一次，已有工作区会复用。</p>
                </div>
                <span className="dshAgentMigrationProvider"><ProviderGlyph /> Codex</span>
              </div>
              <div className="dshAgentMigrationGroup">
                <div className="dshAgentMigrationGroupHead">
                  <strong><label><input type="checkbox" checked={allProjectsSelected} onChange={toggleAllProjects} /> 全选项目</label></strong>
                  <span>已选 {selectedProjects.size} / {scan.projects.length}</span>
                </div>
              </div>
              {scan.projects.map((project) => (
                <label className="dshAgentMigrationSession" key={project.projectId}>
                  <input type="checkbox" checked={selectedProjects.has(project.projectId)} onChange={() => toggleProject(project.projectId)} />
                  <span>
                    <span className="dshAgentMigrationTitle">{project.name}</span>
                    <span className="dshAgentMigrationPath">{project.roots.join(' · ') || '没有项目根目录记录'}</span>
                  </span>
                  <span className="dshAgentMigrationBadges">
                    <span className="dshAgentMigrationBadge">{project.sessionCount} 条会话</span>
                    <span className="dshAgentMigrationBadge">{project.existingWorkspaces} / {project.roots.length} 个工作区</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="dshAgentMigrationCard">
              <div className="dshAgentMigrationCardHead">
                <div>
                  <h2>Codex 未归档会话</h2>
                  <p>勾选后先预览；新会话需要完全退出并重新打开 Buddy 才会出现在侧边栏。</p>
                </div>
                <span className="dshAgentMigrationProvider"><ProviderGlyph /> Codex</span>
              </div>
              <div className="dshAgentMigrationGroup">
                <div className="dshAgentMigrationGroupHead">
                  <strong><label><input type="checkbox" checked={allSelected} onChange={toggleAll} /> 全选</label></strong>
                  <span>已选 {selected.size} / {scan.sessions.length}</span>
                </div>
              </div>
              {groups.length === 0 ? (
                <div className="dshAgentMigrationEmpty">
                  当前没有符合固定口径的 Codex 会话。确认 Codex 已安装并至少有一个未归档的交互会话。
                </div>
              ) : groups.map((group) => (
                <div className="dshAgentMigrationGroup" key={group.name}>
                  <div className="dshAgentMigrationGroupHead">
                    <strong>{group.name}</strong>
                    <span>{group.sessions.length} 条</span>
                  </div>
                  {group.sessions.map((session) => (
                    <label className="dshAgentMigrationSession" key={session.threadId}>
                      <input type="checkbox" checked={selected.has(session.threadId)} onChange={() => toggle(session.threadId)} />
                      <span>
                        <span className="dshAgentMigrationTitle" title={session.title}>{session.title}</span>
                        <span className="dshAgentMigrationPath">{session.cwd}</span>
                      </span>
                      <span className="dshAgentMigrationBadges">
                        <span className={`dshAgentMigrationBadge${session.migrated === 'new' ? ' new' : ''}`}>{stateLabel(session)}</span>
                        {session.running ? <span className="dshAgentMigrationBadge running">运行中 · {session.runningTurns}</span> : null}
                        <span className="dshAgentMigrationBadge">{dateLabel(session.updatedAtMs)}</span>
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </>
        ) : loading ? (
          <div className="dshAgentMigrationEmpty">正在读取 Codex 清单并检查 Buddy 已有会话…</div>
        ) : null}

        {report !== undefined ? (
          <div className="dshAgentMigrationReport" aria-live="polite">
            <h2>{report.dryRun ? '迁移预览' : '迁移结果'}</h2>
            <ul>{report.summary.map((line) => <li key={line}>{line}</li>)}</ul>
            <div className="dshAgentMigrationReportDetails">
              {report.projectResults.map((result) => (
                <div className="dshAgentMigrationResult" key={`project-${result.projectId}`}>
                  <code>{result.status}</code>
                  <span title={result.error ?? result.title}>{result.title} · {result.workspaces.length} 个工作区</span>
                </div>
              ))}
              {report.results.map((result) => (
                <div className="dshAgentMigrationResult" key={result.threadId}>
                  <code>{result.status}</code>
                  <span title={result.error ?? result.title}>{result.title}{result.error === undefined ? '' : ` · ${result.error}`}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
