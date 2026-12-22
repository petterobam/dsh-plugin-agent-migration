/** Scoped styles for the Agent 迁移管理 panel. */

const STYLE_ID = 'dsh-agent-migration-style'

const CSS = `
.dshAgentMigration{--amBrand:var(--dsw-alias-brand-primary,#d65d38);--amText:var(--dsw-alias-label-primary,CanvasText);--amText2:var(--dsw-alias-label-secondary,color-mix(in srgb,CanvasText 72%,transparent));--amText3:var(--dsw-alias-label-tertiary,color-mix(in srgb,CanvasText 54%,transparent));--amBorder:var(--dsw-alias-border-l2,color-mix(in srgb,CanvasText 14%,transparent));--amBg:var(--dsw-alias-bg-layer-1,Canvas);--amBg2:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 3%,Canvas));--amBg3:var(--dsw-alias-bg-layer-3,color-mix(in srgb,CanvasText 6%,Canvas));--amSuccess:#18794e;--amWarning:#a15c07;--amError:#b42318;--amInfo:#2457a7;height:100%;overflow:auto;color:var(--amText);font-family:var(--dsw-font-sans,Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);background:var(--amBg)}
.dshAgentMigration *{box-sizing:border-box}
.dshAgentMigration button,.dshAgentMigration input{font:inherit}
.dshAgentMigration button:focus-visible,.dshAgentMigration input:focus-visible{outline:2px solid color-mix(in srgb,var(--amBrand) 72%,transparent);outline-offset:2px}
.dshAgentMigration code{font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}
.dshAgentMigrationHero{padding:30px 36px 22px;border-bottom:1px solid var(--amBorder);background:linear-gradient(135deg,color-mix(in srgb,var(--amBrand) 8%,var(--amBg)) 0%,var(--amBg) 58%)}
.dshAgentMigrationHeroTop{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;max-width:1180px;margin:0 auto}
.dshAgentMigrationKicker{margin:0 0 8px;color:var(--amBrand);font-size:11px;font-weight:750;letter-spacing:.12em}
.dshAgentMigrationHero h1{margin:0;font-size:28px;font-weight:720;letter-spacing:-.02em}
.dshAgentMigrationLead{max-width:760px;margin:10px 0 0;color:var(--amText2);font-size:14px;line-height:1.7}
.dshAgentMigrationLead code{padding:1px 5px;border-radius:5px;background:var(--amBg3);color:var(--amText);font-size:12px}
.dshAgentMigrationRefresh{flex:none;padding:8px 13px;border:1px solid var(--amBorder);border-radius:9px;background:var(--amBg);color:var(--amText2);font-size:12px;font-weight:600;cursor:pointer}
.dshAgentMigrationRefresh:hover:not(:disabled){border-color:color-mix(in srgb,var(--amBrand) 45%,var(--amBorder));color:var(--amText)}
.dshAgentMigrationRefresh:disabled,.dshAgentMigrationActions button:disabled,.dshAgentMigrationConfirm button:disabled{opacity:.5;cursor:not-allowed}
.dshAgentMigrationHeroMeta{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;max-width:1180px;margin:16px auto 0;color:var(--amText3);font-size:12px}
.dshAgentMigrationPill{padding:4px 9px;border-radius:999px;background:color-mix(in srgb,var(--amSuccess) 11%,transparent);color:var(--amSuccess);font-weight:650}
.dshAgentMigrationTargetMeta{display:inline-flex;align-items:center;gap:5px;min-width:0}
.dshAgentMigrationTargetMeta code{overflow:hidden;color:var(--amText2);text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationBody{display:flex;flex-direction:column;gap:16px;max-width:1180px;margin:0 auto;padding:24px 36px 48px}
.dshAgentMigrationProviders{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.dshAgentMigrationProvider{display:flex;flex-direction:column;gap:8px;min-width:0;padding:14px 15px;border:1px solid var(--amBorder);border-radius:14px;background:var(--amBg);color:var(--amText);text-align:left;cursor:pointer;transition:border-color .16s ease,background .16s ease,box-shadow .16s ease}
.dshAgentMigrationProvider:hover{border-color:color-mix(in srgb,var(--amBrand) 35%,var(--amBorder));background:var(--amBg2)}
.dshAgentMigrationProvider.active{border-color:color-mix(in srgb,var(--amBrand) 62%,var(--amBorder));background:color-mix(in srgb,var(--amBrand) 6%,var(--amBg));box-shadow:0 0 0 1px color-mix(in srgb,var(--amBrand) 18%,transparent)}
.dshAgentMigrationProviderHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
.dshAgentMigrationProviderName{display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:700}
.dshAgentMigrationProviderMark{display:inline-grid;place-items:center;width:25px;height:25px;border-radius:8px;background:var(--amBrand);color:white;font-size:12px;font-weight:800}
.dshAgentMigrationProviderMark.workbuddy{background:#2b6de0}
.dshAgentMigrationProviderMark.doubao-work{background:#6a4bd8}
.dshAgentMigrationProviderMark.dsh-desktop{background:#0f766e;font-size:10px;letter-spacing:-.04em}
.dshAgentMigrationAvailability{padding:3px 7px;border-radius:999px;background:var(--amBg3);color:var(--amText2);font-size:11px;font-weight:650;white-space:nowrap}
.dshAgentMigrationAvailability.ready{background:color-mix(in srgb,var(--amSuccess) 13%,transparent);color:var(--amSuccess)}
.dshAgentMigrationAvailability.no-data{background:color-mix(in srgb,var(--amWarning) 13%,transparent);color:var(--amWarning)}
.dshAgentMigrationAvailability.not-installed{background:var(--amBg3);color:var(--amText2)}
.dshAgentMigrationAvailability.unavailable{background:color-mix(in srgb,var(--amError) 13%,transparent);color:var(--amError)}
.dshAgentMigrationProviderStatus{overflow:hidden;color:var(--amText2);font-size:12px;line-height:1.5;text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationProviderCounts{color:var(--amText3);font-size:11.5px}
.dshAgentMigrationOverview,.dshAgentMigrationCard,.dshAgentMigrationReport{border:1px solid var(--amBorder);border-radius:18px;background:var(--amBg);overflow:hidden}
.dshAgentMigrationOverview{padding:20px 22px}
.dshAgentMigrationOverviewHead{display:flex;align-items:flex-start;justify-content:space-between;gap:24px}
.dshAgentMigrationOverviewCopy{max-width:470px;min-width:220px}
.dshAgentMigrationSectionHeading{display:flex;align-items:center;gap:9px}
.dshAgentMigrationSectionHeading h2{margin:0;font-size:18px;font-weight:720}
.dshAgentMigrationOverviewCopy p{margin:8px 0 0;color:var(--amText2);font-size:13px;line-height:1.65}
.dshAgentMigrationOverviewCopy .dshAgentMigrationCriterion{padding-top:8px;border-top:1px solid var(--amBorder);color:var(--amText3);font-size:11.5px}
.dshAgentMigrationStats{display:grid;grid-template-columns:repeat(6,minmax(78px,1fr));gap:8px;min-width:0;flex:1}
.dshAgentMigrationStat{display:flex;flex-direction:column;gap:3px;min-width:0;padding:10px 11px;border-radius:11px;background:var(--amBg2)}
.dshAgentMigrationStatLabel{color:var(--amText3);font-size:11px;white-space:nowrap}
.dshAgentMigrationStat strong{font-size:20px;font-variant-numeric:tabular-nums;line-height:1.15}
.dshAgentMigrationStatHint{overflow:hidden;color:var(--amText3);font-size:10.5px;text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationPaths{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--amBorder)}
.dshAgentMigrationPathBlock{display:flex;flex-direction:column;gap:4px;min-width:0}
.dshAgentMigrationPathBlock>span{color:var(--amText3);font-size:11px;font-weight:650}
.dshAgentMigrationPathBlock code{overflow-wrap:anywhere;color:var(--amText2);font-size:11.5px;line-height:1.55}
.dshAgentMigrationPathBlock small{color:var(--amText3);font-size:10.5px}
.dshAgentMigrationNotice{display:flex;gap:8px;margin-top:13px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--amInfo) 25%,transparent);border-radius:10px;background:color-mix(in srgb,var(--amInfo) 7%,transparent);color:var(--amText2);font-size:11.5px;line-height:1.55}
.dshAgentMigrationNotice strong{flex:none;color:var(--amInfo);font-size:11.5px}
.dshAgentMigrationActions{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;padding:12px 14px;border:1px solid var(--amBorder);border-radius:14px;background:var(--amBg2)}
.dshAgentMigrationSelectionTools{display:flex;flex-wrap:wrap;gap:8px}
.dshAgentMigrationSelectionTools button{padding:6px 9px;border:1px solid var(--amBorder);border-radius:8px;background:var(--amBg);color:var(--amText2);font-size:11.5px;cursor:pointer}
.dshAgentMigrationSelectionTools button:hover:not(:disabled){border-color:color-mix(in srgb,var(--amBrand) 40%,var(--amBorder));color:var(--amText)}
.dshAgentMigrationActionSummary{margin-right:auto;color:var(--amText2);font-size:12px}
.dshAgentMigrationActionSummary strong{color:var(--amText);font-variant-numeric:tabular-nums}
.dshAgentMigrationActionButtons{display:flex;gap:8px}
.dshAgentMigrationSecondaryButton,.dshAgentMigrationPrimaryButton{padding:8px 13px;border-radius:9px;font-size:12px;font-weight:680;cursor:pointer}
.dshAgentMigrationSecondaryButton{border:1px solid var(--amBorder);background:var(--amBg);color:var(--amText)}
.dshAgentMigrationPrimaryButton{border:1px solid var(--amBrand);background:var(--amBrand);color:white}
.dshAgentMigrationSecondaryButton:hover:not(:disabled){border-color:color-mix(in srgb,var(--amBrand) 48%,var(--amBorder))}
.dshAgentMigrationPrimaryButton:hover:not(:disabled){filter:brightness(1.06)}
.dshAgentMigrationConfirm{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:18px 20px;border:1px solid color-mix(in srgb,var(--amBrand) 42%,var(--amBorder));border-radius:16px;background:color-mix(in srgb,var(--amBrand) 7%,var(--amBg));box-shadow:0 8px 24px color-mix(in srgb,var(--amBrand) 8%,transparent)}
.dshAgentMigrationConfirm h2{margin:0;font-size:15px;font-weight:700}
.dshAgentMigrationConfirm p{margin:6px 0 0;color:var(--amText2);font-size:12.5px;line-height:1.65}
.dshAgentMigrationConfirm p strong{color:var(--amText)}
.dshAgentMigrationConfirm .dshAgentMigrationConfirmHint{color:var(--amText3);font-size:11.5px}
.dshAgentMigrationConfirmButtons{display:flex;flex:none;gap:8px}
.dshAgentMigrationCardHead{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;padding:17px 19px 14px;border-bottom:1px solid var(--amBorder)}
.dshAgentMigrationCardHead h2,.dshAgentMigrationReport h2{margin:0;font-size:15px;font-weight:700}
.dshAgentMigrationCardHead p{margin:5px 0 0;color:var(--amText3);font-size:11.5px;line-height:1.55}
.dshAgentMigrationRepair{border-color:color-mix(in srgb,var(--amInfo) 24%,var(--amBorder))}
.dshAgentMigrationRepair .dshAgentMigrationCardHead{align-items:center}
.dshAgentMigrationRepairResult{display:flex;flex-direction:column;gap:5px;padding:12px 19px;color:var(--amText2);font-size:11.5px;line-height:1.55}
.dshAgentMigrationRepairResult code{overflow-wrap:anywhere;color:var(--amText3);font-size:10.5px}
.dshAgentMigrationRepairResult small{color:var(--amWarning);font-size:11px;line-height:1.5}
.dshAgentMigrationInlineCount{flex:none;padding:4px 8px;border-radius:999px;background:var(--amBg3);color:var(--amText2);font-size:11px;font-weight:650;white-space:nowrap}
.dshAgentMigrationProjectList{display:flex;flex-direction:column}
.dshAgentMigrationProject{display:grid;grid-template-columns:20px minmax(0,1fr);gap:10px;align-items:start;padding:13px 19px;border-top:1px solid var(--amBorder)}
.dshAgentMigrationProject:first-child{border-top:0}
.dshAgentMigrationProject:hover,.dshAgentMigrationSession:hover{background:var(--amBg2)}
.dshAgentMigrationProject input,.dshAgentMigrationSession input{width:16px;height:16px;margin:2px 0 0;accent-color:var(--amBrand);cursor:pointer}
.dshAgentMigrationProjectBody{display:flex;flex-direction:column;gap:4px;min-width:0}
.dshAgentMigrationProjectTitle{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.dshAgentMigrationProjectTitle strong{font-size:13px}
.dshAgentMigrationTinyBadge{padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--amBrand) 10%,transparent);color:var(--amBrand);font-size:10.5px;font-weight:650}
.dshAgentMigrationTinyBadge.muted{background:var(--amBg3);color:var(--amText2)}
.dshAgentMigrationProjectRoot{overflow-wrap:anywhere;color:var(--amText3);font-size:11.5px;line-height:1.5}
.dshAgentMigrationProjectRoot.missing{color:var(--amWarning)}
.dshAgentMigrationGroups{display:flex;flex-direction:column}
.dshAgentMigrationGroup+.dshAgentMigrationGroup{border-top:1px solid var(--amBorder)}
.dshAgentMigrationGroupHead{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 19px;background:var(--amBg2);color:var(--amText2);font-size:11.5px}
.dshAgentMigrationGroupHead strong{color:var(--amText);font-size:12px}
.dshAgentMigrationSession{display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:10px;align-items:start;padding:13px 19px;border-top:1px solid var(--amBorder)}
.dshAgentMigrationGroupHead+.dshAgentMigrationSession{border-top:0}
.dshAgentMigrationSession.disabled{background:color-mix(in srgb,var(--amBg2) 55%,transparent)}
.dshAgentMigrationSession.disabled strong{color:var(--amText2)}
.dshAgentMigrationSessionBody{display:flex;flex-direction:column;gap:4px;min-width:0}
.dshAgentMigrationSessionTitleRow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.dshAgentMigrationTitle{overflow:hidden;max-width:100%;font-size:13px;text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationPath{overflow-wrap:anywhere;color:var(--amText3);font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;line-height:1.45}
.dshAgentMigrationReason{color:var(--amWarning);font-size:11.5px;line-height:1.45}
.dshAgentMigrationBadge{padding:3px 7px;border-radius:999px;background:var(--amBg3);color:var(--amText2);font-size:10.5px;font-weight:650;white-space:nowrap}
.dshAgentMigrationBadge.new{background:color-mix(in srgb,var(--amBrand) 13%,transparent);color:var(--amBrand)}
.dshAgentMigrationBadge.running{background:color-mix(in srgb,var(--amWarning) 13%,transparent);color:var(--amWarning)}
.dshAgentMigrationBadge.skipped{background:color-mix(in srgb,var(--amWarning) 11%,transparent);color:var(--amWarning)}
.dshAgentMigrationSessionMeta{display:flex;flex-direction:column;align-items:flex-end;gap:4px;color:var(--amText3);font-size:10.5px;white-space:nowrap}
.dshAgentMigrationSessionMeta span{overflow:hidden;max-width:120px;text-overflow:ellipsis}
.dshAgentMigrationUnsupported{border-color:color-mix(in srgb,var(--amWarning) 26%,var(--amBorder))}
.dshAgentMigrationUnsupportedList,.dshAgentMigrationDroppedList{display:flex;flex-direction:column}
.dshAgentMigrationUnsupportedRow,.dshAgentMigrationDroppedRow{display:flex;flex-direction:column;gap:4px;padding:12px 19px;border-top:1px solid var(--amBorder)}
.dshAgentMigrationUnsupportedRow:first-child,.dshAgentMigrationDroppedRow:first-child{border-top:0}
.dshAgentMigrationUnsupportedRow strong,.dshAgentMigrationDroppedRow strong{font-size:12.5px}
.dshAgentMigrationUnsupportedRow span{color:var(--amWarning);font-size:11.5px;line-height:1.5}
.dshAgentMigrationUnsupportedRow code,.dshAgentMigrationDroppedRow code{overflow-wrap:anywhere;color:var(--amText3);font-size:11px}
.dshAgentMigrationDropped{border-color:color-mix(in srgb,var(--amInfo) 22%,var(--amBorder))}
.dshAgentMigrationEmpty{padding:30px 20px;color:var(--amText3);font-size:12.5px;line-height:1.7;text-align:center}
.dshAgentMigrationError{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--amError) 30%,transparent);border-radius:12px;background:color-mix(in srgb,var(--amError) 7%,transparent);color:var(--amError);font-size:12px;line-height:1.55}
.dshAgentMigrationError strong{font-size:12px}
.dshAgentMigrationStarting{display:flex;flex-direction:column;gap:5px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--amWarning) 32%,transparent);border-radius:12px;background:color-mix(in srgb,var(--amWarning) 8%,transparent);color:var(--amText2);font-size:12px;line-height:1.55}
.dshAgentMigrationStarting strong{color:var(--amWarning);font-size:12px}
.dshAgentMigrationStarting button{align-self:flex-start;margin-top:2px;padding:4px 10px;border:1px solid color-mix(in srgb,var(--amWarning) 40%,transparent);border-radius:999px;background:transparent;color:var(--amWarning);font-size:11.5px;font-weight:600;cursor:pointer}
.dshAgentMigrationStarting button:hover{background:color-mix(in srgb,var(--amWarning) 12%,transparent)}
.dshAgentMigrationReport{padding:19px 20px;border-color:color-mix(in srgb,var(--amBrand) 28%,var(--amBorder));background:color-mix(in srgb,var(--amBrand) 4%,var(--amBg))}
.dshAgentMigrationReportHead{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}
.dshAgentMigrationReportKicker{margin:0 0 5px;color:var(--amBrand);font-size:11px;font-weight:700;letter-spacing:.04em}
.dshAgentMigrationReportBadge{flex:none;padding:4px 8px;border-radius:999px;background:color-mix(in srgb,var(--amSuccess) 12%,transparent);color:var(--amSuccess);font-size:11px;font-weight:650;white-space:nowrap}
.dshAgentMigrationReportBadge.restart{background:color-mix(in srgb,var(--amWarning) 13%,transparent);color:var(--amWarning)}
.dshAgentMigrationReportStats{display:grid;grid-template-columns:repeat(5,minmax(72px,1fr));gap:8px;margin-top:15px}
.dshAgentMigrationSummaryList{margin:14px 0 0;padding-left:18px;color:var(--amText2);font-size:12px;line-height:1.75}
.dshAgentMigrationReportDetails{margin-top:15px;padding-top:13px;border-top:1px solid var(--amBorder)}
.dshAgentMigrationReportDetails h3{margin:0 0 7px;color:var(--amText2);font-size:11.5px;font-weight:700}
.dshAgentMigrationReportDetails h3:not(:first-child){margin-top:14px}
.dshAgentMigrationResultRow{display:grid;grid-template-columns:92px minmax(120px,.8fr) minmax(0,1.4fr);gap:9px;align-items:start;padding:5px 0;font-size:11.5px}
.dshAgentMigrationResultRow strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshAgentMigrationResultMeta{overflow-wrap:anywhere;color:var(--amText3);line-height:1.45}
.dshAgentMigrationResultStatus{display:inline-flex;justify-content:center;padding:2px 6px;border-radius:6px;background:var(--amBg3);color:var(--amText2);font-size:10.5px;font-weight:650;white-space:nowrap}
.dshAgentMigrationResultStatus.created,.dshAgentMigrationResultStatus.would-create,.dshAgentMigrationResultStatus.updated,.dshAgentMigrationResultStatus.would-update{background:color-mix(in srgb,var(--amSuccess) 12%,transparent);color:var(--amSuccess)}
.dshAgentMigrationResultStatus.empty-source,.dshAgentMigrationResultStatus.missing-cwd,.dshAgentMigrationResultStatus.live-session{background:color-mix(in srgb,var(--amWarning) 12%,transparent);color:var(--amWarning)}
.dshAgentMigrationResultStatus.invalid,.dshAgentMigrationResultStatus.failed{background:color-mix(in srgb,var(--amError) 12%,transparent);color:var(--amError)}
@media(max-width:1040px){.dshAgentMigrationProviders{grid-template-columns:repeat(2,minmax(0,1fr))}.dshAgentMigrationOverviewHead{flex-direction:column}.dshAgentMigrationStats{width:100%;grid-template-columns:repeat(3,minmax(0,1fr))}.dshAgentMigrationOverviewCopy{max-width:none}}
@media(max-width:820px){.dshAgentMigrationHero{padding:24px 20px 18px}.dshAgentMigrationBody{padding:18px 20px 32px}.dshAgentMigrationProviders{grid-template-columns:1fr}.dshAgentMigrationProviderStatus{white-space:normal}.dshAgentMigrationActions,.dshAgentMigrationConfirm{align-items:flex-start;flex-direction:column}.dshAgentMigrationActionSummary{margin-right:0}.dshAgentMigrationActionButtons,.dshAgentMigrationConfirmButtons{width:100%}.dshAgentMigrationActionButtons button,.dshAgentMigrationConfirmButtons button{flex:1}.dshAgentMigrationSession{grid-template-columns:20px minmax(0,1fr)}.dshAgentMigrationSessionMeta{grid-column:2;flex-direction:row;align-items:center}.dshAgentMigrationResultRow{grid-template-columns:88px minmax(0,1fr)}.dshAgentMigrationResultMeta{grid-column:2}}
@media(max-width:560px){.dshAgentMigrationHeroTop{flex-direction:column}.dshAgentMigrationStats,.dshAgentMigrationReportStats{grid-template-columns:repeat(2,minmax(0,1fr))}.dshAgentMigrationPaths{grid-template-columns:1fr}.dshAgentMigrationReportHead{flex-direction:column}.dshAgentMigrationCardHead{flex-direction:column;gap:8px}.dshAgentMigrationSelectionTools,.dshAgentMigrationActionButtons,.dshAgentMigrationConfirmButtons{width:100%;flex-direction:column}.dshAgentMigrationActionButtons button,.dshAgentMigrationSelectionTools button,.dshAgentMigrationConfirmButtons button{width:100%}}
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
