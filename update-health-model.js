(function (root, factory) {
  const model = factory();
  if (typeof module === "object" && module.exports) module.exports = model;
  if (root) root.UpdateHealthModel = model;
})(typeof window === "object" ? window : null, function () {
  const HOUR = 3600000;
  const failed = conclusion => ['failure','timed_out','cancelled'].includes(conclusion);
  function evaluate({ runs = [], sourceLastSuccessAt = null, now = Date.now(), ttlHours = 24, verifiedPublications = [], dailyOutcomes = [], outcomeLabels = {} } = {}) {
    const time = Number.isFinite(Number(now)) ? Number(now) : Date.parse(now);
    const completed = runs.filter((run) => run.status === "completed")
      .sort((left, right) => Date.parse(right.created_at || 0) - Date.parse(left.created_at || 0));
    const latest = completed[0] || null;
    const verified = new Set(verifiedPublications.filter(p=>p.confirmed && p.receiptMatches && p.event==='schedule'
      && p.hashes?.length && p.hashes.every(h=>h.matched) && ['acquisition','validation','savePublish'].every(k=>p.stages?.[k]===true)).map(p=>String(p.runId)));
    const outcomeFor = run => dailyOutcomes.find(row => row.runId === String(run?.id) && row.attempt === (run?.run_attempt || 1));
    const published = run=>run.conclusion==='success' || verified.has(String(run.id))
      || ['recovered','source-warning'].includes(outcomeFor(run)?.state);
    const successDates = completed.filter(published).map(run => outcomeFor(run)?.publicVerifiedAt || run.updated_at || run.created_at)
      .filter(at => Number.isFinite(Date.parse(at)) && Date.parse(at) <= time);
    const lastSuccessAt = successDates.sort((a,b) => Date.parse(b) - Date.parse(a))[0] || null;
    let workflowConsecutiveFailures = 0;
    for(const run of completed) {
      if(run.conclusion==='success')break;
      if(failed(run.conclusion))workflowConsecutiveFailures++;
    }
    let consecutiveFailures = 0;
    for (const run of completed) {
      if (published(run)) break;
      if (failed(run.conclusion)) consecutiveFailures += 1;
    }
    const sourceTime = Date.parse(sourceLastSuccessAt || "");
    const runTime = Date.parse(lastSuccessAt || "");
    const sourceAgeHours = Number.isFinite(sourceTime) && Number.isFinite(time) ? Math.max(0, (time - sourceTime) / HOUR) : null;
    const runAgeHours = Number.isFinite(runTime) && Number.isFinite(time) ? Math.max(0, (time - runTime) / HOUR) : null;
    const reasons = [];
    const latestOutcome=outcomeFor(latest);
    const partialPublished=latestOutcome?.state==='source-warning' || !latestOutcome && latest?.conclusion==='failure' && verified.has(String(latest.id));
    if(partialPublished)reasons.push('Dailyの一部取得元が失敗・正常データは必須検証/保存/公開照合済み');
    else if (latestOutcome?.state==='recovered') reasons.push('Dailyは退避原票から回収・公開照合済み（元実行の失敗は履歴に保持）');
    else if (latestOutcome && outcomeLabels[latestOutcome.state]) reasons.push(`Daily：${outcomeLabels[latestOutcome.state]}`);
    else if (latest?.conclusion === 'cancelled') reasons.push('Daily：実行が取り消し');
    else if (failed(latest?.conclusion)) reasons.push(`Daily Fast Updateが${consecutiveFailures}回連続失敗`);
    if (sourceAgeHours === null || sourceAgeHours >= ttlHours) reasons.push(`みんトレ主要データの取得が${ttlHours}時間以上停止`);
    if (runAgeHours !== null && runAgeHours >= ttlHours) reasons.push(`日次更新の成功が${ttlHours}時間以上なし`);
    return {
      status: reasons.some(r => !r.includes('元実行の失敗は履歴に保持')) ? "alert" : latest ? "ok" : "unknown",
      reasons, consecutiveFailures, workflowConsecutiveFailures, partialPublished, sourceLastSuccessAt,
      sourceAgeHours: sourceAgeHours === null ? null : Math.round(sourceAgeHours * 10) / 10,
      lastSuccessfulRunAt: lastSuccessAt,
      runAgeHours: runAgeHours === null ? null : Math.round(runAgeHours * 10) / 10,
      latestRunId: latest?.id || null,
      latestRunConclusion: latest?.conclusion || null,
      latestRunUrl: latest?.html_url || null,
      latestOutcome: latestOutcome?.state || null,
      dailyOutcomes,
    };
  }
  function fingerprint(health) {
    return JSON.stringify({
      status: health?.status || null,
      reasons: health?.reasons || [],
      consecutiveFailures: health?.consecutiveFailures || 0,
      sourceLastSuccessAt: health?.sourceLastSuccessAt || null,
      lastSuccessfulRunAt: health?.lastSuccessfulRunAt || null,
      latestRunId: health?.latestRunId || null,
      latestRunConclusion: health?.latestRunConclusion || null,
    });
  }
  function isMarketSourceCaution(issue) {
    return issue.key === 'source:toreca-souba:payload-unchanged';
  }
  function issueCategory(issue) {
    if (isMarketSourceCaution(issue)) return '確認が必要';
    const text = `${issue.key || ''} ${issue.reason || ''}`;
    if (/書き込み競合による後回し|公開工程で取り消し/.test(text)) return '公開の後回し・取り消し';
    if (/独立監視未登録/.test(text)) return 'アクセス・手動対応待ち';
    if (/workflow-failure|保存.*失敗|競合|起動前失敗|監視取得失敗/.test(text)) return '取得処理の故障';
    if (/403|認証|sign.?in|log.?in|許諾|独立監視未登録/i.test(text)) return 'アクセス・手動対応待ち';
    if (/stalled|停滞|進捗なし|期限超過|以上停止|以上なし|stale/.test(text)) return '鮮度未達・進捗停滞';
    return '確認が必要';
  }
  function monitorIssues(observation={},now=Date.now(),ttlHours=6) {
    const issues=[];
    const time=Date.parse(observation.lastSuccessAt||'');
    if(observation.status==='failed')issues.push({key:'monitor:workflow-failure',reason:'監視取得失敗：'+String(observation.error||'原因未記録'),url:observation.url});
    if(!Number.isFinite(time)||now-time>=ttlHours*HOUR)issues.push({key:'monitor:stale',reason:`監視自身の成功観測が${ttlHours}時間以上なし／取得更新の成功とは別`,url:observation.url});
    return issues;
  }
  function summarizeIssue(issue) {
    const text = String(issue.reason || '');
    const category = issueCategory(issue);
    if (/退避原票から回収・公開照合済み/.test(text))
      return {cause:'Dailyの保存分は回収済み',impact:'元実行の結論と公開の結果を個別に記録',action:'取得元や期限の警告は別途確認'};
    if (/書き込み競合による後回し|公開工程で取り消し/.test(text))
      return {cause:text.replace(/^Daily：/,''),impact:'この回の公開は未確認',action:'退避と原票回収の状況を確認'};
    if (/原票退避あり・未公開/.test(text))
      return {cause:'保存済み・未公開',impact:'取得済み原票を退避',action:'原票を照合し公開工程を再試行'};
    if (/Pages公開照合待ち/.test(text))
      return {cause:'Pages公開照合待ち',impact:'保存・push済み',action:'公開済みの版と受領証を照合'};
    if (issue.key?.endsWith(':source-failure') || /取得元工程が失敗|Dailyの一部取得元が失敗/.test(text))
      return {cause:'一部の取得元が失敗',impact:'正常データは保持し必須検証を継続',action:'停止理由を確認。検証不合格なら公開しない'};
    if (/Cannot find module|dependency|依存|MODULE_NOT_FOUND/i.test(text))
      return {cause:'PSA実行ファイルの依存不足',impact:'新規取得が停止（保存済みデータは保持）',action:'修正版で再実行・認証操作とは別'};
    if (/403|認証|sign.?in|log.?in/i.test(text))
      return {cause:(text.split(/[:：]/)[0].slice(0,24)||'取得元')+'：アクセス・認証待ち',impact:'この取得元の更新を停止',action:'正規ページで認証を確認。制限は回避しない'};
    if (/curl 55|connection.*reset|公開.*失敗|push|競合/i.test(text))
      return {cause:'保存後の公開失敗',impact:'取得済みデータは保持',action:'再取得せず公開工程だけ再試行'};
    if (/独立監視未登録/.test(text))
      return {cause:'PC独立監視は未登録',impact:'起動前の観測に制約',action:'登録権限の確認が必要'};
    return {cause:category,impact:text.split(/\r?\n/)[0].slice(0,100),action:'詳細と実行履歴を確認'};
  }
  function sourceOnlyFailure(execution,runId) {
    if(String(execution?.runId)!==String(runId))return false;
    const failed=(execution.runs||[]).filter(r=>r.processStatus==='failed');
    return failed.length>0 && failed.every(r=>r.failureClass==='source-acquisition');
  }
  return { evaluate, fingerprint, issueCategory, isMarketSourceCaution, summarizeIssue, monitorIssues, sourceOnlyFailure };
});
