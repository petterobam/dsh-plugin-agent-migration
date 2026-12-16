const STYLE_ID = 'dsh-agent-migration-style'

const CSS = `
.dshAgentMigration{box-sizing:border-box;display:flex;height:100%;min-height:0;flex-direction:column;overflow:auto;background:var(--dsw-alias-bg-base,transparent);color:var(--dsw-alias-label-primary,inherit)}
.dshAgentMigration *{box-sizing:border-box}
.dshAgentMigrationHero{padding:34px 40px 24px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));background:linear-gradient(135deg,color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 8%,transparent),transparent 58%)}
.dshAgentMigrationKicker{margin:0 0 8px;color:var(--dsw-alias-brand-primary,#d65d38);font-size:10px;font-weight:750;letter-spacing:.18em}
.dshAgentMigrationHero h1{margin:0;font-family:var(--dsw-font-display,inherit);font-size:32px;font-weight:580;letter-spacing:-.04em}
.dshAgentMigrationIntro{max-width:780px;margin:12px 0 0;color:var(--dsw-alias-label-secondary,#777);font-size:13px;line-height:1.75}
.dshAgentMigrationBody{display:flex;flex:1;flex-direction:column;gap:16px;padding:24px 40px 40px}
.dshAgentMigrationToolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dshAgentMigrationButton{min-height:36px;padding:0 16px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.22));border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent);color:inherit;font:inherit;font-size:12px;font-weight:650;cursor:pointer}
.dshAgentMigrationButton:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 45%,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.08))}
.dshAgentMigrationButton.primary{border-color:transparent;background:var(--dsw-alias-label-primary,#1d1b17);color:var(--dsw-alias-bg-base,#fff)}
.dshAgentMigrationButton.danger{border-color:color-mix(in srgb,var(--dsw-alias-label-error,#b42318) 42%,transparent);color:var(--dsw-alias-label-error,#b42318)}
.dshAgentMigrationButton:disabled{opacity:.48;cursor:default}
.dshAgentMigrationHint{color:var(--dsw-alias-label-tertiary,#999);font-size:11px}
.dshAgentMigrationStats{display:grid;grid-template-columns:repeat(5,minmax(100px,1fr));gap:10px}
.dshAgentMigrationStat{padding:14px 16px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));border-radius:14px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,transparent) 86%,transparent)}
.dshAgentMigrationStat strong{display:block;font-size:22px;font-weight:560;letter-spacing:-.03em}
.dshAgentMigrationStat span{display:block;margin-top:4px;color:var(--dsw-alias-label-tertiary,#999);font-size:10px}
.dshAgentMigrationMeta{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;padding:13px 15px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));border-radius:14px;background:var(--dsw-alias-bg-layer-2,transparent);font-size:11px}
.dshAgentMigrationMeta div{min-width:0}.dshAgentMigrationMeta strong{display:block;margin-bottom:4px;font-size:10px;color:var(--dsw-alias-label-tertiary,#999)}.dshAgentMigrationMeta code{font-family:var(--dsw-font-mono,ui-monospace,monospace);word-break:break-all}
.dshAgentMigrationCard{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.16));border-radius:16px;background:var(--dsw-alias-bg-layer-1,transparent);overflow:hidden}
.dshAgentMigrationCardHead{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:16px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.14))}
.dshAgentMigrationCardHead h2{margin:0;font-size:14px;font-weight:650}.dshAgentMigrationCardHead p{margin:5px 0 0;color:var(--dsw-alias-label-tertiary,#999);font-size:11px}
.dshAgentMigrationProvider{display:inline-flex;align-items:center;gap:7px;padding:5px 9px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 12%,transparent);color:var(--dsw-alias-brand-primary,#d65d38);font-size:10px;font-weight:700}
.dshAgentMigrationDot{width:6px;height:6px;border-radius:50%;background:currentColor}
.dshAgentMigrationGroup{border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.12))}.dshAgentMigrationGroup:first-child{border-top:0}
.dshAgentMigrationGroupHead{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 18px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,transparent) 72%,transparent);font-size:11px}
.dshAgentMigrationGroupHead strong{font-weight:650}.dshAgentMigrationGroupHead span{color:var(--dsw-alias-label-tertiary,#999)}
.dshAgentMigrationSession{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:10px;align-items:start;padding:13px 18px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.1))}
.dshAgentMigrationSession:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.06))}
.dshAgentMigrationSession input{margin-top:2px;accent-color:var(--dsw-alias-brand-primary,#d65d38)}
.dshAgentMigrationTitle{overflow:hidden;font-size:12px;font-weight:600;text-overflow:ellipsis;white-space:nowrap}.dshAgentMigrationPath{margin-top:4px;color:var(--dsw-alias-label-tertiary,#999);font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:10px;word-break:break-all}
.dshAgentMigrationBadges{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:5px}.dshAgentMigrationBadge{padding:4px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.1));color:var(--dsw-alias-label-secondary,#777);font-size:9px;white-space:nowrap}.dshAgentMigrationBadge.running{background:color-mix(in srgb,var(--dsw-alias-label-warning,#b54708) 14%,transparent);color:var(--dsw-alias-label-warning,#b54708)}.dshAgentMigrationBadge.new{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 14%,transparent);color:var(--dsw-alias-brand-primary,#d65d38)}
.dshAgentMigrationNotice{padding:13px 15px;border:1px solid color-mix(in srgb,var(--dsw-alias-label-warning,#b54708) 30%,transparent);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-label-warning,#b54708) 8%,transparent);font-size:11px;line-height:1.65}
.dshAgentMigrationError{padding:13px 15px;border:1px solid color-mix(in srgb,var(--dsw-alias-label-error,#b42318) 32%,transparent);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-label-error,#b42318) 8%,transparent);color:var(--dsw-alias-label-error,#b42318);font-size:12px;line-height:1.6}
.dshAgentMigrationReport{padding:16px 18px;border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 24%,var(--dsw-alias-border-l2,transparent));border-radius:16px;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#d65d38) 5%,var(--dsw-alias-bg-layer-1,transparent))}.dshAgentMigrationReport h2{margin:0 0 10px;font-size:14px}.dshAgentMigrationReport ul{margin:0;padding-left:18px;color:var(--dsw-alias-label-secondary,#777);font-size:11px;line-height:1.75}.dshAgentMigrationReportDetails{margin-top:12px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.14));padding-top:10px}.dshAgentMigrationResult{display:grid;grid-template-columns:84px minmax(0,1fr);gap:10px;padding:5px 0;font-size:10px}.dshAgentMigrationResult code{font-family:var(--dsw-font-mono,ui-monospace,monospace);color:var(--dsw-alias-label-tertiary,#999)}.dshAgentMigrationResult span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationEmpty{padding:34px 18px;text-align:center;color:var(--dsw-alias-label-tertiary,#999);font-size:12px;line-height:1.7}
@media(max-width:900px){.dshAgentMigrationHero{padding:26px 20px 20px}.dshAgentMigrationBody{padding:18px 20px 28px}.dshAgentMigrationStats{grid-template-columns:repeat(2,minmax(0,1fr))}.dshAgentMigrationMeta{grid-template-columns:1fr}.dshAgentMigrationSession{grid-template-columns:22px minmax(0,1fr)}.dshAgentMigrationBadges{grid-column:2;justify-content:flex-start}}
`

export function installAgentMigrationStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined
  if (document.getElementById(STYLE_ID) !== null) return () => undefined
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
  return () => { style.remove() }
}
