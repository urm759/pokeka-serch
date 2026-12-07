const fs=require('node:fs'),path=require('node:path'),{testCommands}=require('./workflow_structure');
const WORKFLOWS=['watch-data-health.yml','priority-price-refresh.yml','daily-fast-update.yml','safe-checkpoint-backfill.yml'];
function inventory(root=path.join(__dirname,'..')){
 const workflows=Object.fromEntries(WORKFLOWS.map(name=>[name,testCommands(fs.readFileSync(path.join(root,'.github/workflows',name),'utf8'))]));
 const required=require(path.join(root,'work/update_validation')).REQUIRED.map(n=>'work/'+n+'.js');
 const tests=[...new Set([...Object.values(workflows).flat(),...required,'work/test_gemrate_identity_match.js','work/test_gemrate_collection_expansion.js','work/test_market_warnings.js','work/test_backtest_model.js','work/test_buyback_acquisition_pause.js','work/test_buyback_hold_recheck.js','work/test_ui_data.js','work/test_challenge_tier.js','work/test_workflow_structure.js','work/test_operational_ci_coverage.js','work/test_candidate_transition_log.js','work/test_price_gap_observations.js','work/test_marketplace_fallback.js','work/test_stock_watch_reference.js','work/test_candidate_boundary.js','work/test_price_integrity_freshness.js','work/test_health_issue.js','work/test_pages_release.js','work/test_overseas_glance_loading.js','work/test_psa_bulk_plans.js','work/test_user_near_miss.js','work/test_raw_median_line.js','work/test_drop_guard.js','work/test_mintore_raw_price_guard.js','work/test_recovery_continuation.js','work/test_calculation_pass_reuse.js','work/test_compact_purchase_list.js','work/test_lazy_ratio_coverage.js','work/test_bottom_watch.js','work/test_weekly_capacity.js','work/test_psa10_rate_reference.js','work/test_ai_picks.js'])].sort();
 for(const file of tests)if(!/^work\/test_[\w-]+\.js$/.test(file)||!fs.existsSync(path.join(root,file)))throw Error('Operational regression missing: '+file);
 return {workflows,required,tests,scope:'Static Node tests of Watch/Priority/Daily/Safe including regression branches, plus mandatory publication tests. No source acquisition.',sourceRequests:0,llmCalls:0,codexCalls:0};
}
module.exports={WORKFLOWS,inventory};
if(require.main===module)console.log(JSON.stringify(inventory()));
