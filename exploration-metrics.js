(function(root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./decision-model.js') : root.PurchaseDecisionModel,
    typeof module === 'object' && module.exports ? require('./psa10-listing-counts.js') : root.Psa10ListingCounts);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ExplorationMetrics = api;
})(typeof window === 'object' ? window : globalThis, function(decisionModel, listingCounts) {
  const finite = n => typeof n === 'number' && Number.isFinite(n);
  const referenceMedianCache=new WeakMap(), candidateMedianCache=new WeakMap();
  function percent(numerator, denominator) {
    return finite(numerator) && finite(denominator) && denominator > 0 ? (numerator / denominator - 1) * 100 : null;
  }
  function inRange(value, minimum, maximum) {
    return minimum == null && maximum == null || finite(value) && (minimum == null || value >= minimum) && (maximum == null || value <= maximum);
  }
  function offerPrice(offer, now = Date.now()) {
    const age = offer?.updatedAt ? (now - Date.parse(offer.updatedAt)) / 3600000 : NaN;
    const stockAge = offer?.inventoryAt ? (now - Date.parse(offer.inventoryAt)) / 3600000 : NaN;
    return offer?.available === true && offer?.fresh === true && finite(offer.value) && offer.value > 0 && age >= 0 && age <= 48 && stockAge >= 0 && stockAge <= 48 ? offer.value : null;
  }
  function referenceMedian(card, now=Date.now()) {
    const a=card.priceAggregation || {},comparison=a.comparison,allRows=comparison ? [...comparison.included,...comparison.excluded] : a.included || [],reasons=[],warnings=[],origins=new Set();
    const cacheKey=JSON.stringify([allRows.map(r=>[r.value,r.updatedAt,r.url,r.kind,r.source,r.valid,r.conditionAccepted,r.languageAccepted,r.quarantined,r.upstreamSource,r.originId,r.merchantId,r.available,r.inventoryKnown,r.comparisonReasons]),a.value,comparison?.conflicted??a.conflicted,card.priceIntegrity?.disputed,card.identityReviewRequired,card.dataQuality?.manualReview,decisionModel.hasBlockingDataAnomaly(card.dataQuality)]);
    const cached=referenceMedianCache.get(a);
    if(cached?.key===cacheKey&&now>=cached.at&&now<=cached.expires)return cached.result;
    const freshAt=r=>typeof r.updatedAt==='string'&&r.updatedAt.includes('T')&&Number.isFinite(Date.parse(r.updatedAt))&&Date.parse(r.updatedAt)<=now&&now-Date.parse(r.updatedAt)<=48*3600000;
    // Keep historical quotes in the original aggregation. Only this independent
    // exploration basis is rebuilt; purchase limits and GO retain their inputs.
    const adoptable=r=>freshAt(r)&&(!comparison||!r.comparisonReasons?.length);
    const omitted=allRows.filter(r=>!adoptable(r)),rows=allRows.filter(adoptable);
    let independent=0,unknown=0,expiresAt=Infinity;
    const evidence=rows.map(r=>{
      let host='';try{host=new URL(r.url).hostname.toLowerCase().replace(/^www\./,'');}catch{}
      if(!host||!/^https?:\/\//.test(r.url || '')||!finite(r.value)||r.value<=0||r.valid===false||r.conditionAccepted===false)reasons.push('中央値の採用価格・出典・状態の根拠不足');
      const direct=/^(cardrush-pokemon\.jp|hareruya2\.com|yuyu-tei\.jp|torecacamp-pokemon\.com|magicardshop\.jp)$/.test(host);
      const origin=r.upstreamSource || r.originId || r.merchantId || (direct?host:null);
      const at=Date.parse(r.updatedAt),fresh=typeof r.updatedAt==='string'&&r.updatedAt.includes('T')&&Number.isFinite(at)&&at<=now&&now-at<=48*3600000;
      if(!fresh)reasons.push('中央値の採用価格に古値・日時不明あり');
      else expiresAt=Math.min(expiresAt,at+48*3600000);
      if(origin){if(origins.has(origin))reasons.push('中央値の採用元に転載・同一店舗の重複あり');else{origins.add(origin);independent++;}}
      else unknown++;
      return {source:r.source,origin:origin || null,url:r.url || null,price:r.value,observedAt:r.updatedAt || null,fresh,kind:r.kind || '価格区分未確認'};
    });
    if(!rows.length)reasons.push(allRows.length?'中央値の採用価格に古値・日時不明あり':'素体参考中央値未取得');
    if(omitted.length)warnings.push(`古値・参考価格・仕様保留等${omitted.length}元を参考中央値から除外・原価格と日時は履歴保持`);
    if((a.included || []).length>1&&rows.length<2)reasons.push('新鮮な採用根拠が1元以下・過去の複数元を単一店舗で代用しない');
    if((comparison?.conflicted??a.conflicted)||card.priceIntegrity?.disputed||card.identityReviewRequired||card.dataQuality?.manualReview||decisionModel.hasBlockingDataAnomaly(card.dataQuality))reasons.push('中央値の価格対立・仕様照合保留');
    if(rows.length===1)warnings.push('単一ソース参考');
    if(unknown)warnings.push('集計元の内訳・独立性未確認'+unknown+'元（独立店舗数に加算しない）');
    warnings.push('中央値で実際に購入できるとは限らない・購入GOとは別');
    const sorted=rows.map(r=>r.value).filter(v=>finite(v)&&v>0).sort((x,y)=>x-y),n=sorted.length;
    const rebuilt=n?(sorted[Math.floor(n/2)]+sorted[Math.floor((n-1)/2)])/2:null;
    const result={value:reasons.length?null:rebuilt,displayValue:rebuilt,historicalValue:finite(a.value)?a.value:null,count:rows.length,independent,unknown,
      min:rows.length?Math.min(...rows.map(r=>r.value)):null,max:rows.length?Math.max(...rows.map(r=>r.value)):null,
      rows:evidence,omitted:omitted.map(r=>({source:r.source,url:r.url || null,price:r.value,observedAt:r.updatedAt || null,reason:r.comparisonReasons?.join('／')||'古値・日時不明・参考中央値不採用'})),reasons:[...new Set(reasons)],warnings,reference:true,expiresAt};
    const future=allRows.map(r=>Date.parse(r.updatedAt)).filter(t=>Number.isFinite(t)&&t>now);
    referenceMedianCache.set(a,{key:cacheKey,at:now,expires:Math.min(expiresAt,...future.map(t=>t-1)),result});
    return result;
  }
  function candidateMedian(card, now = Date.now()) {
    const aggregation = card.priceAggregation || {};
    const comparison = aggregation.comparison;
    const base = referenceMedian(card, now);
    if (!comparison || comparison.conflicted || card.priceIntegrity?.disputed || card.identityReviewRequired
      || card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality)) return base;

    const cached = candidateMedianCache.get(base);
    if (cached && now >= cached.at && now <= cached.expires) return cached.result;
    const latest = new Map();
    for (const row of [...comparison.included, ...comparison.excluded]) {
      let host;
      try { host = new URL(row.url).hostname.replace(/^www\./, ''); } catch { continue; }
      const direct = /^(cardrush-pokemon\.jp|hareruya2\.com|yuyu-tei\.jp|torecacamp-pokemon\.com|magicardshop\.jp)$/.test(host);
      const origin = row.upstreamSource || row.originId || row.merchantId || (direct ? host : null);
      const at = Date.parse(row.updatedAt);
      if (!origin || typeof row.updatedAt !== 'string' || !row.updatedAt.includes('T') || !(at <= now && now - at <= 48 * 3600000)) continue;
      if (!latest.has(origin) || at > latest.get(origin).at) latest.set(origin, {row, at, direct});
    }
    const available = [], sold = [];
    for (const [origin, {row, direct}] of latest) {
      if (row.kind !== '販売価格' || !finite(row.value) || row.value <= 0 || row.valid === false || row.conditionAccepted === false
        || row.languageAccepted === false || row.quarantined || !/^https?:\/\//.test(row.url)
        || row.comparisonReasons?.some(reason => reason !== '同一店舗・転載の重複')) continue;
      const item = {source:row.source, origin, url:row.url, price:row.value, observedAt:row.updatedAt, fresh:true, kind:row.kind};
      if (row.available === true) available.push(item);
      else if (direct && row.available === false && row.inventoryKnown === true) sold.push({...item, soldOut:true});
    }
    const rows = available.length >= 2 ? available : [...available, ...sold];
    const prices = rows.map(row => row.price).sort((a,b) => a-b), n = prices.length;
    const displayValue = n ? (prices[Math.floor(n/2)] + prices[Math.floor((n-1)/2)])/2 : null;
    const soldOutRows = rows.filter(row => row.soldOut);
    const complete = n >= 2;
    const reasons = complete ? [] : ['新鮮な独立2店舗の中央値根拠不足'];
    if (!complete) reasons.push(...base.reasons);
    const result = {...base, value:complete ? displayValue : null, displayValue, count:n, independent:n, unknown:0, rows,
      soldOutRows:complete ? soldOutRows : [], min:prices[0] ?? null, max:prices.at(-1) ?? null, reasons,
      expiresAt:Math.min(base.expiresAt, ...rows.map(row => Date.parse(row.observedAt) + 48 * 3600000))};
    candidateMedianCache.set(base, {at:now, expires:Math.min(result.expiresAt, ...Array.from(latest.values(), ({at}) => at + 48 * 3600000)), result});
    return result;
  }
  function referenceBuy(card, guide, now=Date.now()) {
    const median=referenceMedian(card,now), offer=offerPrice(card.currentStoreOffer,now);
    const blocked=card.identityReviewRequired || card.dataQuality?.manualReview || decisionModel.hasBlockingDataAnomaly(card.dataQuality)
      || card.priceIntegrity?.disputed || (card.priceAggregation?.comparison || card.priceAggregation)?.conflicted;
    const candidates=[{kind:'store',label:'現在買える状態A価格',value:offer,reason:offer==null?'在庫なし・価格未取得または期限切れ':null},
      {kind:'guide',label:'利益確保の仕入れ目安・現相場基準',value:guide?.eligible && guide.capState==='available' && finite(guide.cap) && guide.cap>0 ? guide.cap:null,
        reason:guide?.capState==='loss-at-zero'?'仕入れ不能':guide?.capState==='available' && guide.cap===0?'仕入れ目安0円・最安比較対象外':guide?.eligible?'仕入れ目安算出不可':(guide?.reasons||[]).join('／')||'仕入れ目安算出不可'},
      {kind:'median',label:'素体参考相場・中央値',value:median.value,reason:median.reasons.join('／')}];
    if(blocked)for(const c of candidates){c.value=null;c.reason='価格対立・仕様確認待ち';}
    const observedOut=[...(card.storePriceAudit||[]),...(card.currentStoreOffer?[card.currentStoreOffer]:[])].some(r=>{const age=now-Date.parse(r.inventoryAt||'');return (r.available===false||r.stock===0)&&age>=0&&age<=48*3600000&&r.identityVerified!==false;});
    const adopted=candidates.filter(c=>finite(c.value)&&c.value>0).sort((a,b)=>a.value-b.value)[0];
    return {value:adopted?.value??null,kind:adopted?.kind??null,label:adopted?.label||'参考買値算出不可',candidates,
      reasons:adopted?[]:[...new Set(candidates.map(c=>c.reason).filter(Boolean))],warnings:median.warnings,
      expiresAt:median.expiresAt,reference:true,availability:offer!=null?'在庫あり・実店舗採算は別':observedOut?'確認店の在庫なし・入荷待ち':'購入先未確認・価格／在庫の再確認待ち'};
  }
  function meanSale(mean, buy, fee, feeRate, extra) {
    if (![mean,buy,fee,feeRate,extra].every(finite) || mean <= 0 || buy < 0 || fee < 0 || extra < 0 || feeRate < 0 || feeRate >= 100 || buy + fee <= 0) return {net:null,profit:null,roi:null};
    const net = mean * (1 - feeRate / 100) - extra, profit = net - buy - fee;
    return {net,profit,roi:profit / (buy + fee) * 100};
  }
  // The single-grade outcome has no hit-rate or lower-grade dependency. Costs
  // already subtracted from net are reserved in capital, never subtracted twice.
  function singleGradeSale(net,buy,fee,costs) {
    if(![net,buy,fee,costs].every(finite)||buy<0||fee<0||costs<0||buy+fee+costs<=0)return {profit:null,roi:null,investment:null};
    const investment=buy+fee+costs,profit=net-buy-fee;
    return {profit,roi:profit/investment*100,investment};
  }
  function atPurchase(economics, buy, fee) {
    if (!finite(economics?.expectedSale) || !finite(buy) || buy < 0 || !finite(fee) || buy + fee <= 0) return null;
    const profit = economics.expectedSale - buy - fee;
    return {...economics,purchasePrice:buy,expectedProfit:profit,expectedRoi:profit / (buy + fee) * 100};
  }
  function efficiency(economics, buy, fee, costs, returnDays, saleDays, payoutDays) {
    const period = [returnDays,saleDays,payoutDays].every(finite) && returnDays > 0 && saleDays >= 0 && payoutDays >= 0 ? returnDays + saleDays + payoutDays : null;
    const unavailable = {investment:null,profit:null,roi:null,days:finite(period) ? period : null,annual:null};
    if (![buy,fee,costs,returnDays,saleDays,payoutDays].every(finite) || buy < 0 || fee < 0 || costs < 0
      || returnDays <= 0 || saleDays < 0 || payoutDays < 0 || !finite(economics?.expectedSale)) return unavailable;
    const investment = buy + fee + costs, days = period;
    if (!(investment > 0 && days > 0) || !finite(investment) || !finite(days)) return unavailable;
    // expectedSale already includes selling fees/deductions/extra costs. Do not subtract them twice.
    const profit = economics.expectedSale - buy - fee, roi = profit / investment * 100;
    const annual = roi * 365 / days;
    return [profit,roi,annual].every(finite) ? {investment,profit,roi,days,annual} : unavailable;
  }
  function coverage(summary, cardId, mode, selected, now = Date.now()) {
    const shops = Object.entries(summary?.shops || {}).filter(([id,s]) => mode === 'selected' ? selected.includes(id) : mode !== 'mail' || s.fulfilment !== 'store');
    let confirmed = 0, listed = 0, observed = 0, posted = 0;
    const dates = new Set(), rows = summary?.cards?.[cardId] || {};
    for (const [id,s] of shops) {
      const row = rows[id] || {};
      const postedDays = new Set(row.listedDays || []), incompleteDays = new Set(s.identityIncompleteDays || []);
      const knownDays = [...new Set(s.completeDays || [])].filter(date => !incompleteDays.has(date) || postedDays.has(date));
      const age = s.currentConfirmedAt ? (now - Date.parse(s.currentConfirmedAt)) / 3600000 : NaN;
      if (age >= 0 && age <= 48 && (s.currentIdentityComplete !== false || row.currentListed === true)) { confirmed++; listed += Number(row.currentListed === true); }
      observed += knownDays.length; posted += knownDays.filter(date=>postedDays.has(date)).length;
      for (const date of knownDays) dates.add(date);
    }
    return {totalShops:shops.length,confirmedShops:confirmed,listedShops:confirmed ? listed : null,currentRate:confirmed ? listed / confirmed * 100 : null,
      observedShopDays:observed,postedShopDays:posted,observedDays:dates.size,
      rate30:observed ? posted / observed * 100 : null,averageShops30:dates.size ? posted / dates.size : null,
      retrievalCoverage:shops.length ? observed / (shops.length * 30) * 100 : null};
  }
  const observationPeriods = [7,30,75,200];
  function migrateObservationSettings(input, url = false) {
    const value = {...input}, previous = {};
    for (const suffix of ['Min','Max']) {
      const old = (url ? 'obs90' : 'observation90')+suffix;
      const next = (url ? 'obs75' : 'observation75')+suffix;
      if (Object.hasOwn(value,old)) {
        previous[old]=value[old];
        if (!Object.hasOwn(value,next)) value[next]=value[old];
        delete value[old];
      }
    }
    const scenario=url?'effScenario':'efficiencyScenario';
    if (value[scenario]==='obs90') { previous[scenario]='obs90'; value[scenario]='obs75'; }
    return {value,previous,changed:Object.keys(previous).length>0};
  }
  function observation(summary, id, current, days, now = null) {
    const indices = {7:[0,1,7],30:[2,3,4],75:[5,6,8],200:[9,10,11]}[days];
    const row = summary?.cards?.[id];
    // Never relabel the compact slot of an old 90-day summary as 75 days.
    if (days === 75 && !summary?.periods?.includes(75)) return {days,mean:null,count:null,age:null,delta:null,reference:true,latest:null,stale:true};
    const [mean,count,age] = indices ? indices.map(i=>row?.[i]) : [];
    const valid = finite(mean) && mean > 0 && Number.isInteger(count) && count > 0 && count <= days;
    const required = summary?.minimumObservationDays?.[days] ?? days;
    const reference = !valid || count < required || days === 200 && row?.[12] > 0;
    const latest = finite(age) && age >= 0 && Number.isFinite(Date.parse(summary?.asOf))
      ? new Date(Date.parse(summary.asOf+'T00:00:00Z')-age*86400000).toISOString().slice(0,10) : null;
    const evaluationDay=now==null?summary?.asOf:new Date(now+9*3600000).toISOString().slice(0,10),evaluatedAge=latest?Math.round((Date.parse(evaluationDay)-Date.parse(latest))/86400000):null;
    const drawdownIndex=summary?.drawdownIndices?.[days], drawdown=drawdownIndex == null ? null : row?.[drawdownIndex];
    return {days,mean:valid ? mean : null,count:valid ? count : null,age:finite(age) ? age : null,
      drawdown:valid && count >= 2 && finite(drawdown) && drawdown <= 0 ? drawdown : null,
      drawdownReference:count < days || (row?.[summary?.observationEvidenceIndices?.[days]] ?? 1) > 0,
      delta:valid && finite(current) && current > 0 ? percent(current,mean) : null,reference,latest,
      sourceAsOf:summary?.asOf||null,evaluationDay,windowCurrent:summary?.asOf===evaluationDay,evaluatedAge,stale:!latest || evaluatedAge==null || evaluatedAge<0 || evaluatedAge > (summary?.staleObservationDays ?? 2)};
  }
  function purchaseOfferUrl(offer) {
    if(!offer?.available||!offer.fresh||offer.purchaseEligible===false||!finite(offer.value)||offer.value<=0)return null;
    return purchaseProductUrl(offer);
  }
  // Link validation only. Historical links do not assert fresh stock or price.
  function purchaseProductUrl(offer) {
    let url;try{url=new URL(offer?.url);}catch{return null;}
    if(url.protocol!=='https:'||url.username||url.password)return null;
    const host=url.hostname.replace(/^www\./,''), source=String(offer.source||'');
    const direct=host==='hareruya2.com'&&/晴れる屋/.test(source)&&/^\/products\/[^/]+\/?$/.test(url.pathname)
      ||host==='torecacamp-pokemon.com'&&/トレカキャンプ/.test(source)&&/^\/products\/[^/]+\/?$/.test(url.pathname)
      ||host==='cardrush-pokemon.jp'&&/ラッシュ/.test(source)&&/^\/product\/\d+\/?$/.test(url.pathname)
      ||url.origin==='https://www.c-labo-online.jp'&&source==='カードラボ'&&/^\/product\/\d+$/.test(url.pathname)
      ||url.origin==='https://pokemon.fukufukutoreka.com'&&source==='福福トレカ通販'&&/^\/products\/detail\/\d+$/.test(url.pathname)
      ||host==='magicardshop.jp'&&source==='magi状態A'&&/^\/product\/\d+\/?$/.test(url.pathname)
      ||host==='yuyu-tei.jp'&&/遊々亭/.test(source)&&/^\/sell\/poc\/card\/[^/]+\/[^/]+\/?$/.test(url.pathname);
    return direct?url.href:null;
  }
  function variation(summary,card,now=Date.now(),requested=null) {
    const explicit=[75,200].includes(requested),window=summary?.variation?.periods?.[requested];
    const status=window?.status?.[card.id],base={days:requested,count:status?.[0]??0,span:status?.[1]??0,gap:status?.[2]??null,latest:status?.[3]??null,first:status?.[4]??null,reference:true};
    const currentDay=new Date(now+9*3600000).toISOString().slice(0,10);
    const partial=explicit&&status&&status[3]<=currentDay&&status[4]<=status[3]&&Number.isInteger(status[0])&&status[0]>0&&status[0]<=requested&&status[1]>=status[0]&&status[1]<=requested;
    const range=partial&&finite(status[7])&&status[7]>0&&finite(status[8])&&status[8]>=status[7]?{min:status[7],max:status[8]}:{};
    const numerical=partial&&status[0]>=2&&finite(status[5])&&status[5]>=0&&finite(status[6])&&status[6]<=0&&status[6]>=-100&&range.min>0?{cv:status[5],drawdown:status[6],...range}:range;
    const historical=partial&&Date.parse(currentDay)-Date.parse(status[3])>2*86400000;
    // A partial observed interval can have a descriptive label without passing
    // the requested 75/200-day coverage gate. Never promote it to full-period evidence.
    const referenceEligible=partial&&!historical&&status[0]>=15&&status[1]>=14&&status[0]/status[1]>=.5&&Number.isInteger(status[2])&&status[2]>=0&&status[2]<=7
      &&Number.isFinite(Date.parse(status[3]))&&Number.isFinite(Date.parse(status[4]))&&Math.round((Date.parse(status[3])-Date.parse(status[4]))/86400000)+1===status[1]
      &&finite(numerical.cv)&&finite(numerical.drawdown)&&!card.identityReviewRequired&&!card.psa10Audit?.specificationMismatch;
    const classify=(cv,dd)=>cv>=20||dd<=-30?'大きい':cv>=8||dd<=-15?'中程度':'小さい';
    const referenceAssessment={referenceEligible,referenceLabel:referenceEligible?classify(numerical.cv,numerical.drawdown):null};
    const evidence=explicit?window?.cards?.[card.id]:requested===7?summary?.variation?.short?.cards?.[card.id]:summary?.variation?.cards?.[card.id];
    const means=observationPeriods.map(d=>observation(summary,card.id,card.psa10,d,now)).filter(r=>r.mean>0&&!r.stale);
    const direction=means.find(r=>r.days===(explicit?requested:30))||means[0],delta=direction?.delta;
    const trend=delta==null?'方向不明':delta>5?'上昇方向':delta< -5?'下落方向':'平均付近';
    if(!evidence){
      const labels={history:'実測履歴なし',evidence:'確認済み実測なし・旧記録の根拠不足',days:'確認済み観測日数不足',span:'実観測期間不足',gap:'連続欠測7日超',stale:'最終観測が古い',dispersion:'ばらつき・最大下落の計算材料不足'};
      let reasons=explicit?(window?.unavailable?.[card.id]||[status?'days':'evidence']):summary?.variation?.unavailable?.[card.id]||summary?.variation?.defaultUnavailable;
      if(historical)reasons=[...new Set([...(reasons||[]),'stale'])];
      return {...(explicit?base:{}),...numerical,...referenceAssessment,assessmentEligible:false,measurementState:historical?'historical':partial?'partial':'missing',label:'判断材料不足',trend,reason:reasons?.length?reasons.map(r=>labels[r]||r).join('／'):'実測のばらつき・観測充足不足。重複する4期間を独立根拠にしない'};
    }
    const [days,cv,drawdown,count,span,gap,latest]=evidence;
    const age=Math.floor((now+9*3600000)/86400000)-Date.parse(latest)/86400000;
    if(!(age>=0&&age<=2&&count>=(days===7?5:15)&&count/days>=.5&&span>=(days===7?5:14)&&gap<=(days===7?2:7)))return {...(explicit?base:{}),...numerical,assessmentEligible:false,measurementState:partial?'historical':'missing',label:'判断材料不足',trend,reason:'観測不足・古値・日時不正'};
    if(![cv,drawdown].every(finite))return {...(explicit?base:{}),...numerical,assessmentEligible:false,measurementState:partial?'historical':'missing',label:'判断材料不足',trend,reason:'ばらつき・最大下落の根拠不足'};
    const label=classify(cv,drawdown);
    return {label,trend,assessmentEligible:true,measurementState:'sufficient',days,cv,drawdown,count,span,gap,latest,first:evidence[9]??null,min:evidence[7]??null,max:evidence[8]??null,reference:count<days,excluded:summary?.variation?.excluded?.[card.id]||0,reason:'確認済み実測のみ。記述的な参考区分：変動係数20%/最大下落30%以上は大、8%/15%以上は中。予測・GO条件ではない'};
  }
  function variationTone(label) { return {'大きい':'variation-large','中程度':'variation-medium','小さい':'variation-small'}[label]||'variation-unknown'; }
  function priceGap(summary,card,now=Date.now()) {
    const data=summary?.priceGap,r=data?.cards?.[card.id];
    if(!r)return {current:null,mean75:null,mean7:null,count75:null,count7:null,direction:'判断材料不足',reason:'同日・同仕様の両価格観測未取得'};
    const last=data.times[r[6]],first=data.times[r[7]],rawAt=data.times[r[12]],marketAt=data.times[r[13]],day=new Date(now+9*3600000).toISOString().slice(0,10);
    const fresh=at=>Number.isFinite(Date.parse(at))&&Date.parse(at)<=now&&now-Date.parse(at)<=48*3600000;
    const current=finite(r[0])&&fresh(rawAt)&&fresh(marketAt)&&r[11]===card.psa10?r[0]:null;
    const validDirection=summary.asOf===day&&r[2]>=38&&r[4]>=5&&r[9]<=7&&fresh(rawAt)&&fresh(marketAt)&&finite(r[5]);
    const change=validDirection?r[5]:null;
    return {current,mean75:r[1],count75:r[2],mean7:r[3],count7:r[4],change,direction:change==null?'判断材料不足':change>5?'拡大':change< -5?'縮小':'横ばい',last,first,span:r[8],gap:r[9],raw:r[10],psa10:r[11],rawAt,marketAt,reference:r[2]<75,source:data.source,reason:change==null?'方向は7日5観測日・75日38観測日以上、同基準日・連続欠測7日以内・新鮮な比較が必要':'直近7日平均−75日平均。±5％ポイント以内は横ばい。'};
  }
  function observationExclusions(summary, card, settings) {
    const reasons = [];
    for (const days of observationPeriods) {
      const minimum = settings['observation'+days+'Min'], maximum = settings['observation'+days+'Max'];
      if (minimum == null && maximum == null) continue;
      const label = days+'日観測乖離率';
      if (minimum != null && maximum != null && minimum > maximum) { reasons.push(label+'・下限＞上限'); continue; }
      const value = observation(summary,card.id,card.psa10,days);
      if (value.delta == null) reasons.push(label+'・平均または現相場未取得');
      else if (value.reference && settings.observationIncludeReference === false) reasons.push(label+'・観測不足の参考値を対象外');
      else {
        const tolerance = Number.EPSILON * 8 * Math.max(1,Math.abs(value.delta),Math.abs(minimum ?? 0),Math.abs(maximum ?? 0));
        if (minimum != null && value.delta < minimum-tolerance || maximum != null && value.delta > maximum+tolerance) reasons.push(label+'条件');
      }
    }
    return reasons;
  }
  function observationEconomics(summary, card, view, days, policy, feeRate, extra, now = Date.now()) {
    const observed = observation(summary,card.id,card.psa10,days,now);
    const row=summary?.cards?.[card.id], index=summary?.observationEvidenceIndices?.[days] ?? ({7:13,30:14,75:15,200:12})[days];
    const legacy=row?.[index];
    observed.unverifiedDays=Number.isInteger(legacy) && legacy >= 0 ? legacy : row?.[12] === 0 ? 0 : null;
    // New mean-efficiency assumptions require every calendar day for a non-sparse label.
    // This does not change existing observation-deviation filter thresholds.
    observed.reference = observed.reference || observed.count !== days || observed.unverifiedDays !== 0;
    const warnings = [], reasons = [];
    if (policy !== 'marketplace') reasons.push('選択した買取出口の同条件平均要約未整備（店舗・仕様・減額の照合が必要）・フリマへの自動切替なし');
    if (observed.mean == null) reasons.push(days+'日観測平均未取得');
    const today = Math.floor((now+9*3600000)/86400000);
    const age = observed.latest ? today-Date.parse(observed.latest)/86400000 : null;
    if (observed.mean != null && (age == null || age < 0 || age > (summary?.staleObservationDays ?? 2))) reasons.push('観測平均の最終観測が古い・日時不正');
    if (![view.assumedRate,view.lowerGradePrice,feeRate,extra].every(finite) || view.assumedRate < 0 || view.assumedRate > 1 || view.lowerGradePrice <= 0 || feeRate < 0 || feeRate >= 100 || extra < 0) reasons.push('想定10率・PSA9現在価格・費用未取得');
    if (observed.reference) warnings.push(`参考・観測不足 ${observed.count ?? 0}/${days}日（欠測${days-(observed.count ?? 0)}日）`);
    if (observed.unverifiedDays !== 0) warnings.push(`参考・観測の取得根拠未確認 ${observed.unverifiedDays == null ? '日数未集計' : observed.unverifiedDays+'日'}。日時・仕様の証拠は捏造しない`);
    if (finite(card.psa10) && observed.mean > card.psa10) warnings.push('平均が現在相場より高い：下落局面では楽観的な試算になる可能性。平均への回帰・返却時売価の保証なし');
    warnings.push('PSA10は国内日次観測平均／非10は現在の国内PSA9価格で仮置き。実成約平均・買取平均ではない');
    const lowerGradePrice = card.psa9Audit?.estimated === false ? decisionModel.capPsa9SalePrice(view.lowerGradePrice, observed.mean) : view.lowerGradePrice;
    const expectedSale = reasons.length ? null : (view.assumedRate * observed.mean + (1-view.assumedRate)*lowerGradePrice)*(1-feeRate/100)-extra;
    return {expectedSale:finite(expectedSale) ? expectedSale : null,observed:{...observed,age},warnings,reasons};
  }
  function buybackObservationEconomics(summary,card,view,days,settings,now=Date.now()) {
    const reasons=[],warnings=[],median=xs=>{const s=xs.slice().sort((a,b)=>a-b),n=s.length;return n?s[Math.floor(n/2)]/2+s[Math.floor((n-1)/2)]/2:null;};
    if(!summary)reasons.push('機能データ未生成・買取平均要約未取得');
    const shops=[],unavailable={unacquired:0,held:0,expired:0,days:0,unusable:0};
    const selected=id=>!(settings.mode==='selected' && !settings.selected.includes(id) || settings.mode==='mail' && summary?.shops?.[id]?.fulfilment==='store');
    for(const [id,row] of Object.entries(summary?.cards?.[card.id]||{})) {
      const meta=summary.shops?.[id], quote=card.buybackAnalysis?.rows?.find(r=>r.shopId===id);
      if(settings.mode==='selected' && !settings.selected.includes(id) || settings.mode==='mail' && meta?.fulfilment==='store')continue;
      const [mean,count,at]=row.periods?.[days]||[],age=(now-Date.parse(at))/3600000;
      if(row.identity!==card.identityKey || quote?.quarantined) {unavailable.held++;continue;}
      if(quote?.stale || age>48) {unavailable.expired++;continue;}
      if(!finite(mean) || mean<=0 || !Number.isInteger(count) || count<1 || count>days) {unavailable.days++;continue;}
      if(!quote?.valid || quote.campaign || quote.temporaryCampaign || !(age>=0 && age<=48)) {unavailable.unusable++;continue;}
      shops.push({id,mean,count,at,travel:meta?.fulfilment==='store'?settings.travel:0});
    }
    for(const quote of card.buybackAnalysis?.rows || []) {
      if(!selected(quote.shopId) || summary?.cards?.[card.id]?.[quote.shopId])continue;
      if(quote.quarantined || quote.identityHeld || /仕様|照合|取り違え/.test(quote.reason || ''))unavailable.held++;
      else if(summary?.captureHolds?.[card.id]?.[quote.shopId] || summary?.historyIdentityHolds?.[card.id]?.[quote.shopId])unavailable.held++;
      else unavailable.unacquired++;
    }
    if(shops.length<2) {
      const cause=unavailable.held?'照合保留':unavailable.expired?'期限切れ':unavailable.days?'観測日数不足':shops.length?'利用可能店舗不足':'未取得';
      reasons.push('買取平均：'+cause,'買取出口不足・同仕様の新鮮な平均が2店舗未満');
    }
    const material=[view.assumedRate,view.lowerGradePrice,settings.feeRate,settings.extra,settings.deduction,settings.travel];
    if(!material.every(finite)||view.assumedRate<0||view.assumedRate>1||view.lowerGradePrice<=0||settings.feeRate<0||settings.feeRate>=100||settings.extra<0||settings.travel<0||settings.deduction<0||settings.deduction>5)reasons.push('想定10率・PSA9現在価格・費用未取得');
    const mean=median(shops.map(s=>s.mean)),travel=median(shops.map(s=>s.travel)),count=shops.length?Math.min(...shops.map(s=>s.count)):null;
    const latest=shops.length?shops.map(s=>s.at).sort()[0]:null;
    const observed={days,mean,count,latest:latest?new Date(Date.parse(latest)+9*3600000).toISOString().slice(0,10):null,unverifiedDays:0,reference:count!==days,stores:shops.map(s=>s.id),source:'買取店舗別観測平均の中央値'};
    if(observed.reference)warnings.push(`参考・買取平均の観測不足 ${count??0}/${days}日（店舗別最少・欠測補完なし）`);
    const current=median(shops.map(s=>card.buybackAnalysis.rows.find(r=>r.shopId===s.id)?.buybackPrice).filter(finite));
    if(finite(current)&&mean>current)warnings.push('買取平均が現在の買取価格より高い：下落局面では楽観的な試算になる可能性。平均回帰の保証なし');
    warnings.push('PSA10は選択した買取店舗の観測平均／非10は現在国内PSA9のフリマ手取りで仮置き。PSA8以下未評価');
    const p10Net=mean*(1-settings.deduction/100)-settings.extra-travel;
    const lowerNet=view.lowerGradePrice*(1-settings.feeRate/100)-settings.extra;
    const expectedSale=reasons.length?null:view.assumedRate*p10Net+(1-view.assumedRate)*lowerNet;
    return {expectedSale:finite(expectedSale)?expectedSale:null,travelCost:travel||0,expiresAt:shops.length?Math.min(...shops.map(s=>Date.parse(s.at)+48*3600000)):Infinity,observed,reasons,warnings,unavailable,exitLabel:'買取店（店舗別平均の中央値）'};
  }
  function meanEfficiencyEconomics(summary,buybackSummary,card,view,days,policy,settings,now=Date.now()) {
    const market=policy==='buyback'?null:observationEconomics(summary,card,view,days,'marketplace',settings.feeRate,settings.extra,now);
    const store=policy==='marketplace'?null:buybackObservationEconomics(buybackSummary,card,view,days,settings,now);
    if(policy==='marketplace')return {...market,travelCost:0,exitLabel:'フリマ（日次相場観測平均）'};
    if(policy==='buyback')return store;
    const reasons=[...market.reasons,...store.reasons];
    const chosen=reasons.length?store:market.expectedSale<=store.expectedSale?market:store;
    return {...chosen,expectedSale:reasons.length?null:chosen.expectedSale,travelCost:chosen===store?store.travelCost:0,
      exitLabel:reasons.length?'両出口・根拠不足（自動切替なし）':`${chosen===store?'買取店':'フリマ'}（両出口平均の保守側）`,
      expiresAt:store.expiresAt,reasons,warnings:[...market.warnings,...store.warnings],observed:{...chosen.observed,reference:market.observed.reference||store.observed.reference,
        exitObservations:{marketplace:market.observed,buyback:store.observed}}};
  }
  function periodEfficiencyAverage(rows) {
    const adopted=rows.filter(row=>finite(row.annual));
    return {annual:adopted.length ? adopted.reduce((sum,row)=>sum+row.annual,0)/adopted.length : null,
      adopted:adopted.length,total:rows.length,reference:adopted.some(row=>row.calculationState==='reference'||row.observation?.reference)};
  }
  function efficiencyUnavailableLabel(row) {
    const reason=String(row?.reason || row?.reasons?.join(' / ') || '');
    if(/仕様不一致|仕様確認|仕様保留|誤紐付け|価格対立/.test(reason))return '仕様・価格確認待ち';
    if(/採用根拠が1元以下|独立店舗/.test(reason))return '中央値の独立根拠不足';
    if(/中央値/.test(reason))return /店舗|根拠/.test(reason)?'中央値の独立根拠不足':'中央値不足・古値';
    if(row?.purchasePrice==null && /^(未取得|取得停止|期限超過・再確認待ち)$/.test(reason))return reason==='未取得'?'買値不足':reason==='取得停止'?'購入価格の取得停止':'購入価格の期限切れ';
    if(/購入価格|買値|在庫/.test(reason))return /期限|古い/.test(reason)?'購入価格の期限切れ':/在庫/.test(reason)?'在庫なし':'買値不足';
    const meanCause=reason.match(/買取平均：(未取得|照合保留|期限切れ|観測日数不足|利用可能店舗不足)/)?.[1];
    if(meanCause)return '買取平均・'+meanCause;
    if(/買取平均|買取出口不足・同仕様の新鮮な平均/.test(reason))return '買取平均不足';
    if(/観測平均|平均未取得|日次相場/.test(reason))return /古い|期限/.test(reason)?'PSA10平均の古値':'PSA10平均不足';
    if(/PSA9/.test(reason))return 'PSA9価格・根拠不足';
    if(/取得率|想定10率/.test(reason))return '取得率不足';
    if(/買取|出口/.test(reason))return '買取出口不足';
    if(/期間不一致|予測期間/.test(reason))return '予測期間不一致';
    if(/読込|読み込|版不一致/.test(reason))return '要約読込・版不一致';
    return '計算材料不足';
  }
  const buybackRatioBoundaries=Object.freeze({neutralMin:.98,neutralMax:1.02,strongLow:.9,strongHigh:1.1});
  function buybackRatioTone(ratio) {
    const b=buybackRatioBoundaries;
    if(!finite(ratio)||ratio<=0)return {className:'ratio-unknown',label:'比較不可'};
    if(ratio<b.strongLow)return {className:'ratio-low-strong',label:'相場より低い'};
    if(ratio<b.neutralMin)return {className:'ratio-low',label:'相場より低い'};
    if(ratio<=b.neutralMax)return {className:'ratio-neutral',label:ratio===1?'相場と同額':'ほぼ同水準（相場比±2%以内）'};
    return {className:ratio<b.strongHigh?'ratio-high':'ratio-high-strong',label:'相場より高い'};
  }
  function buybackMeanWindows(entries, shops, mode, selected, asOf) {
    const daily=new Map();
    for(const [shop,row] of Object.entries(entries||{})) {
      const meta=shops?.[shop];
      if(!meta||meta.stopped||['pending','retired'].includes(meta.permission)||mode==='selected'&&!selected.includes(shop)||mode==='mail'&&meta.fulfilment==='store')continue;
      for(const [day,ratio] of row.meanDays||[]) {
        if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!finite(ratio)||ratio<=0||day>asOf)continue;
        const values=daily.get(day)||new Map(), merchant=meta.merchantId||shop;
        values.set(merchant,Math.max(values.get(merchant)||0,ratio));daily.set(day,values);
      }
    }
    return Object.fromEntries([7,30,75].map(days=>{
      const adopted=[...daily].filter(([date])=>Date.parse(date)>=Date.parse(asOf)-(days-1)*86400000).sort((a,b)=>a[0].localeCompare(b[0]));
      const means=adopted.map(([,v])=>[...v.values()].reduce((a,b)=>a+b,0)/v.size),count=means.length;
      const stores=new Set(adopted.flatMap(([,v])=>[...v.keys()])).size;
      return [days,{mean:count?means.reduce((a,b)=>a+b,0)/count:null,days:count,
        stores,firstDate:adopted[0]?.[0]||null,lastDate:adopted.at(-1)?.[0]||null,
        aboveDays:means.filter(r=>r>=1).length,aboveRate:count?means.filter(r=>r>=1).length/count*100:null,reference:count!==days||stores<2}];
    }));
  }
  function buybackCurrentStatus(row,meta,identityValid,currentMarket,now,q,policy) {
    const p=row.current||[],[ratio,price,market,at,marketAt,date]=p;
    const fresh=t=>Number.isFinite(Date.parse(t))&&Date.parse(t)<=now&&now-Date.parse(t)<=48*3600000;
    const day=t=>Number.isFinite(Date.parse(t))?new Date(Date.parse(t)+9*3600000).toISOString().slice(0,10):null;
    const fail=(code,reason)=>({valid:false,code,reason});
    if(!identityValid||q?.quarantined||q?.cardMismatchSuspected||q?.matchConfidence&&q.matchConfidence!=='high'
      ||q?.grade&&q.grade!=='PSA10'||q?.currency&&q.currency!=='JPY')return fail('spec-held','仕様照合保留');
    if(['pending','retired'].includes(meta.permission))return fail('permission-held','取得・公開利用保留');
    if(meta.stopped)return fail('source-stopped','取得元停止・履歴のみ');
    if(q?.campaign||q?.quantityLimited||q?.conditionsConfirmed===false)return fail('conditional','条件付き提示・通常倍率へ不採用');
    if(q?.listingActive===false||q?.maxQuantity===0)return fail('ended','受付終了');
    if(q&&(!finite(q.price)||q.price<=0))return fail('quote-missing','現在の買取提示未取得');
    if(q&&(!q.priceDate||day(q.observedAt)!==q.priceDate))return fail('quote-date','提示日・個別確認日時未確認');
    if(q&&finite(q.price)&&q.price!==price)return fail('quote-changed','買取価格変更・再集計待ち');
    if(q&&q.priceDate!==date)return fail('market-day','相場再確認待ち（日付対応）');
    const skew=Math.abs(Date.parse(at)-Date.parse(marketAt))/3600000;
    const timing=!policy||p[7]===date&&day(at)===date&&day(marketAt)===date&&/T\d{2}:/.test(at||'')&&/T\d{2}:/.test(marketAt||'')&&skew<=policy.maxSkewHours;
    if(q?.observedAt&&Date.parse(q.observedAt)!==Date.parse(at)) {
      if(!fresh(q.observedAt))return fail('quote-stale','買取提示が古い・再確認待ち');
      if(policy&&Math.abs(Date.parse(q.observedAt)-Date.parse(marketAt))>policy.maxSkewHours*3600000)return fail('market-time','相場再確認待ち（確認時差）');
      return fail('summary-pending','取得済み・集計待ち');
    }
    if(p[6]===false)return fail('listing-unconfirmed','掲載・提示の照合待ち');
    if(!finite(price)||price<=0||!finite(ratio)||ratio<=0)return fail('quote-missing','有効な買取提示未取得');
    if(!finite(currentMarket))return fail('market-missing','国内PSA10相場未取得');
    if(!fresh(at))return fail('quote-stale','買取提示が48時間外・再確認待ち');
    if(!fresh(marketAt))return fail('market-stale','国内相場が48時間外・再確認待ち');
    if(!timing)return fail(p[7]!==date?'quote-date':'market-time',p[7]!==date?'提示日未確認':'相場再確認待ち（確認時差）');
    if(currentMarket!==market)return fail('market-changed','国内相場更新・再集計待ち');
    return {valid:true,code:null,reason:null};
  }
  function buybackSupport(summary, id, mode, selected = [], now = Date.now(), currentMarket = null, identityKey = null, currentSource = null) {
    const median = values => { const a = values.slice().sort((x,y)=>x-y); return a.length ? (a[Math.floor(a.length/2)] + a[Math.floor((a.length-1)/2)])/2 : null; };
    const support = summary?.support, entries = support?.cards?.[id] || {}, rows = [], daily = new Map();
    const fresh = at => Number.isFinite(Date.parse(at)) && Date.parse(at) <= now && now - Date.parse(at) <= 48 * 3600000;
    for (const [shop, row] of Object.entries(entries)) {
      const meta = support.shops?.[shop];
      if (!meta || mode === 'selected' && !selected.includes(shop) || mode === 'mail' && meta.fulfilment === 'store') continue;
      const identityValid=!identityKey || summary.cards?.[id]?.[shop]?.identity === identityKey;
      const permissionHeld=['pending','retired'].includes(meta.permission);
      const [ratio,price,marketPrice,at,marketAt,date] = row.current;
      const policy=support.timingPolicy, skew=Math.abs(Date.parse(at)-Date.parse(marketAt))/3600000;
      const timingValid=!policy || row.current[7] === date && /T\d{2}:/.test(at || '') && /T\d{2}:/.test(marketAt || '') && skew <= policy.maxSkewHours;
      const latestQuote=currentSource?.cards?.[id]?.shops?.[shop];
      const status=buybackCurrentStatus(row,meta,identityValid,currentMarket,now,latestQuote,policy);
      const valid=status.valid;
      const b = row.baseline || [], g = row.glance || [], standard = b[0] ?? g[0], premium = finite(standard) && standard > 0 ? (ratio / standard - 1) * 100 : null;
      rows.push({shop,merchant:meta.merchantId || shop,name:meta.name,fulfilment:meta.fulfilment,ratio,price,marketPrice,at,marketAt,date,priceDate:row.current[7] ?? null,timeSkewHours:skew,valid,listingActive:row.current[6]===true,
        standard,premium,samples:b[1] ?? g[1] ?? 0,excluded:b[3] || 0,cohort:b[5],band:b[6],reference:b[7] ?? g[2] ?? true,topPct:b[8] ?? g[3] ?? null,periods:row.periods,premiumPeriods:row.premium,
        reason:status.reason,reasonCode:status.code,latestQuote:latestQuote?{price:latestQuote.price,date:latestQuote.priceDate,at:latestQuote.observedAt,active:latestQuote.listingActive}:null});
      if(!identityValid || permissionHeld || meta.stopped)continue;
      for (const [day,rate] of row.days || []) {
        if (!finite(rate)) continue;
        if (!daily.has(day)) daily.set(day,new Map());
        const values = daily.get(day), merchant = meta.merchantId || shop;
        values.set(merchant, values.has(merchant) ? Math.min(values.get(merchant),rate) : rate);
      }
    }
    const current = new Map();
    for (const row of rows.filter(r=>r.valid)) if (!current.has(row.merchant) || row.ratio < current.get(row.merchant).ratio) current.set(row.merchant,row);
    const currentRows = [...current.values()], rates = currentRows.map(r=>r.ratio), latest = currentRows.map(r=>r.at).sort().at(-1) || null;
    const highestQuote = rows.filter(r=>r.valid).sort((a,b)=>b.ratio-a.ratio || b.at.localeCompare(a.at) || a.shop.localeCompare(b.shop))[0] || null;
    // Demand display only: each physical merchant contributes its best eligible
    // selected channel once. Keep the existing conservative median/score untouched.
    const merchantOffers=new Map();
    for(const row of rows.filter(r=>r.valid).sort((a,b)=>b.ratio-a.ratio || b.at.localeCompare(a.at) || a.shop.localeCompare(b.shop)))
      if(!merchantOffers.has(row.merchant))merchantOffers.set(row.merchant,row);
    const meanOffers=[...merchantOffers.values()];
    const mean=meanOffers.length?meanOffers.reduce((sum,row)=>sum+row.ratio,0)/meanOffers.length:null;
    const targetMerchants=new Map();
    for(const [shop,meta] of Object.entries(support?.shops || {})) {
      if(meta.permission==='retired'||mode==='selected'&&!selected.includes(shop)||mode==='mail'&&meta.fulfilment==='store')continue;
      const merchant=meta.merchantId || shop, channels=targetMerchants.get(merchant)||[];
      const observed=rows.find(r=>r.shop===shop), q=currentSource?.cards?.[id]?.shops?.[shop];
      const listingAt=q?.observedAt || observed?.at;
      const identityCompatible=!identityKey || !summary.cards?.[id]?.[shop]?.identity || summary.cards[id][shop].identity===identityKey;
      const listed=!meta.stopped&&!['pending','retired'].includes(meta.permission)&&fresh(listingAt)
        && identityCompatible && !q?.quarantined && (q ? q.listingActive===true : observed?.listingActive===true);
      channels.push({shop,name:meta.name,fulfilment:meta.fulfilment,listingAt,listed:Boolean(listed),
        comparable:observed?.valid===true,reason:observed?.reason || (meta.stopped?'取得元停止中・掲載有無未確認':meta.permission==='pending'?'取得・公開利用保留':q?.listingActive===false?'受付終了':listed?'掲載確認済み・倍率の比較履歴不足':q?'掲載履歴のみ・新鮮な掲載確認不足':'未取得・掲載有無未確認')});
      targetMerchants.set(merchant,channels);
    }
    const coverageRows=[...targetMerchants].map(([merchant,channels])=>({merchant,channels,
      listed:channels.some(c=>c.listed),comparable:channels.some(c=>c.comparable)}));
    const coverage={target:support?.shops?targetMerchants.size:null,comparable:meanOffers.length,
      above:meanOffers.filter(r=>r.ratio>=1).length,listed:coverageRows.filter(r=>r.listed).length,rows:coverageRows};
    const asOf = new Date(now+9*3600000).toISOString().slice(0,10), windows = {};
    for (const days of [7,30]) {
      const adopted = [...daily].filter(([date])=>date<=asOf && Date.parse(date)>=Date.parse(asOf)-(days-1)*86400000).sort((a,b)=>a[0].localeCompare(b[0]));
      const medians = adopted.map(([,values])=>median([...values.values()])), merchants = new Set(adopted.flatMap(([,v])=>[...v.keys()]));
      windows[days] = {mean:medians.length?medians.reduce((s,r)=>s+r,0)/medians.length:null,median:median(medians),days:medians.length,
        aboveDays:medians.filter(r=>r>=1).length,aboveRate:medians.length?medians.filter(r=>r>=1).length/medians.length*100:null,
        stores:merchants.size,lastDate:adopted.at(-1)?.[0]||null,reference:medians.length!==days};
    }
    const eligibleEntries=Object.fromEntries(Object.entries(entries).filter(([shop])=>!identityKey||summary.cards?.[id]?.[shop]?.identity===identityKey));
    const cached=support?.meanWindows?.[id];
    const hasDays=Object.values(eligibleEntries).some(row=>Object.hasOwn(row,'meanDays'));
    const cachedSelection=cached&&(!identityKey||cached.identity===identityKey)&&mode!=='selected';
    const cachedWindows=cachedSelection?cached[mode==='mail'?'mail':'all']||{}:{};
    const calculatedAt=support?.calculatedAt||null;
    const meanWindows=hasDays?buybackMeanWindows(eligibleEntries,support?.shops,mode,selected,asOf):Object.fromEntries([7,30,75].map(days=>{
      const w=cachedWindows[days],end=Date.parse(asOf),origin=Date.parse(cached?.asOf),first=Date.parse(w?.firstDate);
      // A fixed input window is mathematically unchanged until its earliest
      // adopted day exits. Keep the original source date and collection time.
      const unchanged=w&&Number.isFinite(origin)&&end>=origin&&(w.days===0||Number.isFinite(first)&&first<=end&&first>=end-(days-1)*86400000);
      const previous=w?{...w,sourceAsOf:cached.asOf,calculatedAt}:null;
      return [days,unchanged?{...w,status:'ready',sourceAsOf:cached.asOf,evaluatedAsOf:asOf,calculatedAt}:
        {mean:null,days:null,status:support?.compact?'recalculation-pending':'unavailable',sourceAsOf:cached?.asOf||null,evaluatedAsOf:asOf,calculatedAt,previous}];
    }));
    if(hasDays)for(const w of Object.values(meanWindows))Object.assign(w,{status:'ready',sourceAsOf:support.asOf,evaluatedAsOf:asOf,calculatedAt});
    const historicalAt=date=>{
      const times=Object.entries(eligibleEntries).flatMap(([shop,row])=>{const meta=support.shops[shop],p=row.lastComparable||row.current;
        if(!meta||meta.stopped||['pending','retired'].includes(meta.permission)||mode==='selected'&&!selected.includes(shop)||mode==='mail'&&meta.fulfilment==='store'||p?.[5]!==date||support.timingPolicy&&p[7]!==date)return [];
        const a=Date.parse(p[3]),b=Date.parse(p[4]);return Number.isFinite(a)&&Number.isFinite(b)&&a<=now&&b<=now&&Math.abs(a-b)<=6*3600000?[Math.min(a,b)]:[];});
      return times.length?new Date(Math.max(...times)).toISOString():null;
    };
    for(const w of [...Object.values(windows),...Object.values(meanWindows||{})]){w.lastAt=historicalAt(w.lastDate);w.stale=!w.lastAt||now-Date.parse(w.lastAt)>48*3600000;}
    const referenceRows=[];
    for(const r of rows) {
      if(['pending','retired'].includes(support.shops[r.shop].permission)||identityKey&&summary.cards?.[id]?.[r.shop]?.identity!==identityKey)continue;
      const p=entries[r.shop].lastComparable||entries[r.shop].current,day=t=>Number.isFinite(Date.parse(t))?new Date(Date.parse(t)+9*3600000).toISOString().slice(0,10):null;
      if(!Array.isArray(p)||p[7]!==p[5]||day(p[3])!==p[5]||day(p[4])!==p[5]||Date.parse(p[3])>now||Date.parse(p[4])>now
        ||Math.abs(Date.parse(p[3])-Date.parse(p[4]))>6*3600000||!finite(p[1])||p[1]<=0||!finite(p[2])||p[2]<=0||!finite(p[0])||p[0]<=0)continue;
      const observation={shop:r.shop,merchant:r.merchant,name:r.name,fulfilment:r.fulfilment,reasonCode:r.reasonCode,
        ratio:p[0],price:p[1],marketPrice:p[2],at:p[3],marketAt:p[4],date:p[5]};
      r.lastComparable=observation;referenceRows.push(observation);
    }
    const referenceDate=referenceRows.map(r=>r.date).sort().at(-1),referenceMerchants=new Map();
    for(const r of referenceRows.filter(r=>r.date===referenceDate).sort((a,b)=>b.ratio-a.ratio||b.at.localeCompare(a.at)))if(!referenceMerchants.has(r.merchant))referenceMerchants.set(r.merchant,r);
    const references=[...referenceMerchants.values()];
    const recentReference=references.length?{date:referenceDate,highestQuote:references[0],mean:references.reduce((s,r)=>s+r.ratio,0)/references.length,count:references.length,
      changed:references.some(r=>['ended','quote-changed','market-changed'].includes(r.reasonCode))}:null;
    const reasonCounts={};for(const r of rows.filter(r=>!r.valid))reasonCounts[r.reason]=(reasonCounts[r.reason]||0)+1;
    const heldShops=new Set([...Object.keys(summary?.captureHolds?.[id]||{}),...Object.keys(summary?.historyIdentityHolds?.[id]||{})]);
    const selectedIdentityHold=[...heldShops].some(shop=>{const meta=support?.shops?.[shop];return meta&&!['pending','retired'].includes(meta.permission)&&(mode!=='selected'||selected.includes(shop))&&(mode!=='mail'||meta.fulfilment!=='store');});
    const reason=Object.entries(reasonCounts).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([text])=>text).join('／')||(selectedIdentityHold?'買取原票の名称・仕様照合保留':'対応する比較履歴未取得');
    return {rows,median:median(rates),max:rates.length?Math.max(...rates):null,highestQuote,meanWindows,recentReference,reasonCounts,reason,
      mean,meanCount:meanOffers.length,meanReference:meanOffers.length===1,meanShops:meanOffers.map(r=>r.shop),coverage,
      meanRule:'選択中の同一店は有効な最高提示1件。対象カードの店舗間単純平均。減額・費用なし',
      above:rates.filter(r=>r>=1).length,count:rates.length,latest,windows,
      multiStoreSupport:rates.filter(r=>r>=1).length>=2,
      note:'減額・手数料等を含まない参考支持。掲載は実買取件数ではなく上昇/GOの保証なし。同一店舗は1店、複数受付がある場合は保守側1提示'};
  }
  function stockTrend(sources,now=Date.now()) {
    const movementTone=(net,pairs)=>net==null?'unknown':net===0?'flat':net>0?'increase':Math.abs(net)/Math.max(1,pairs)>=1?'decrease-fast':'decrease';
    sources=[...new Map(sources.map((r,i)=>[r?.sourceId||i,r])).values()];
    const freshSources=sources.filter(Boolean).map(r=>r.stockStatistics?r:{...r,stockStatistics:r.stockTrend?{asOfDate:r.stockTrend[0],pairs7:r.stockTrend[1],pairs30:r.stockTrend[2]}:null}).filter(r=>r?.identityVerified===true&&r.conditionAccepted!==false&&!r.priceQuarantined&&!r.cardMismatchSuspected&&r.listingActive!==false&&Number.isFinite(Date.parse(r.inventoryObservedAt||r.observedAt))&&Date.parse(r.inventoryObservedAt||r.observedAt)<=now&&now-Date.parse(r.inventoryObservedAt||r.observedAt)<=48*3600000&&r.stockStatistics);
    const today=new Date(now+9*3600000).toISOString().slice(0,10),valid=freshSources.filter(r=>r.stockStatistics.asOfDate===today);
    const pending=freshSources.some(r=>r.stockStatistics.asOfDate<today),expired=!freshSources.length&&sources.some(r=>Number.isFinite(Date.parse(r?.inventoryObservedAt||r?.observedAt))&&now-Date.parse(r.inventoryObservedAt||r.observedAt)>48*3600000);
    const flowValid=(r,d)=>{const f=r.stockFlow?.[d];return f&&(!f.asOfDate||f.asOfDate===r.stockStatistics.asOfDate)&&[f.net,f.increase,f.decrease].every(Number.isFinite)&&f.increase>=0&&f.decrease>=0&&Math.abs(f.net-(f.increase-f.decrease))<1e-9&&f.pairs>0&&f.pairs<=d;};
    const conflicts=valid.filter(r=>flowValid(r,7)&&flowValid(r,30)&&(r.stockFlow[30].decrease<r.stockFlow[7].decrease||r.stockFlow[30].increase<r.stockFlow[7].increase||r.stockFlow[30].pairs<r.stockFlow[7].pairs));
    const periods={};for(const d of [7,30]){const rows=valid.filter(r=>Number.isFinite(r['drop'+d])&&r.stockStatistics['pairs'+d]>0),flows=valid.filter(r=>flowValid(r,d)&&!conflicts.includes(r));periods[d]={drop:rows.length?rows.reduce((n,r)=>n+r['drop'+d],0):null,stores:rows.length,pairs:rows.reduce((n,r)=>n+r.stockStatistics['pairs'+d],0),complete:rows.length>0&&rows.every(r=>r.stockStatistics['pairs'+d]===d),
      net:flows.length?flows.reduce((n,r)=>n+r.stockFlow[d].net,0):null,increase:flows.length?flows.reduce((n,r)=>n+r.stockFlow[d].increase,0):null,decrease:flows.length?flows.reduce((n,r)=>n+r.stockFlow[d].decrease,0):null,flowStores:flows.length,flowPairs:flows.reduce((n,r)=>n+r.stockFlow[d].pairs,0),observedDays:flows.length?Math.min(...flows.map(r=>r.stockFlow[d].days)):null,
      first:flows.map(r=>r.stockFlow[d].first).filter(Boolean).sort()[0]||null,last:flows.map(r=>r.stockFlow[d].last).filter(Boolean).sort().at(-1)||null,
      sourceIds:flows.map(r=>r.sourceId),asOfDate:new Date(now+9*3600000).toISOString().slice(0,10),conflictStores:conflicts.length};periods[d].tone=movementTone(periods[d].net,periods[d].flowPairs);}
    const observed=valid.filter(r=>r.stockStatistics.pairs7>=5&&Number.isFinite(r.drop7));
    const daily=observed.length?observed.reduce((n,r)=>n+r.drop7/r.stockStatistics.pairs7,0):null;
    const flow=periods[7],label=flow.net==null?daily==null?pending?'日次再集計待ち':expired?'期限切れ・再確認待ち':'判断材料不足':'増減比較待ち・減少のみ参考':flow.net>0?'在庫増加':flow.net<0?'在庫減少':'横ばい';
    return {periods,label,status:valid.length?'ready':pending?'recalculation-pending':expired?'expired':'unavailable',tone:flow.tone,sameStoreCohort:JSON.stringify(periods[7].sourceIds)===JSON.stringify(periods[30].sourceIds),
      conflictSources:conflicts.map(r=>r.sourceId),rule:'販売枚数ではなく在庫の実測増減。純増減＝補充累計－減少累計。同じ商品URL・カード仕様を確認できた連続日の差だけを合算し、欠測を0埋めしません。対象区間は暦日の範囲で、7日間なら最大7区間・8観測日。掲載終了・訂正を売上に変換せず、店舗・URLごとの採用区間を表示します。旧履歴の減少だけは商品継続未確認の参考値。数量未提供は未取得、期間間の累計矛盾は保留。'};
  }
  function buybackSearch(value,settings={}) {
    const reasons=[],periods={7:value.meanWindows?.[7],30:value.meanWindows?.[30],75:value.meanWindows?.[75]},ref=settings.buybackRatioReference===true;
    // 12-07 4-J (b): when no buyback shop has ever listed the card, say so instead of the generic missing/stale text. Wording only.
    const noListing=Array.isArray(value.rows)&&value.rows.length===0&&value.coverage?.listed===0&&value.coverage?.comparable===0;
    const inputs=[['buybackMeanMin',value.mean,'全体平均買取倍率',value.meanReference],...[7,30,75].map(d=>['buyback'+d+'RatioMin',periods[d]?.mean,d+'日買取倍率',periods[d]?.reference])];
    for(const [field,n,label,reference]of inputs){const min=settings[field];if(min==null)continue;
      if(!finite(min)||min<0){reasons.push(label+'・下限入力を確認');continue;}
      const days=field.match(/^buyback(7|30|75)RatioMin$/)?.[1],w=days?periods[days]:null;
      if(w?.status==='recalculation-pending'){reasons.push(label+'・日次再集計待ち');continue;}if(!finite(n)||w?.stale){reasons.push(label+(noListing&&!finite(n)?'・取得中の買取店に掲載なし':'・未取得／古値／比較根拠不足'));continue;}
      if(reference&&!ref){reasons.push(label+'・参考値を採用しない設定');continue;}
      if(w&&settings.buybackRatioDaysMin!=null&&(!finite(settings.buybackRatioDaysMin)||settings.buybackRatioDaysMin<1||w.days<settings.buybackRatioDaysMin)){reasons.push(label+'・観測日数不足');continue;}
      if(n<min)reasons.push(label+'・下限未達');
    }
    return {reasons,periods,mean:value.mean,includeReference:ref};
  }
  function tradeDemand(summary,id,days,now=Date.now()) {
    const data=summary?.tradeDemand,row=data?.cards?.[id], at=data?.times?.[row?.[days===75?7:days===200?8:2]] || null;
    const n=days===75&&!data?.periods?.includes(75)?null:row?.[{7:0,30:1,75:5,200:6}[days]];
    const measured=Number.isInteger(n)&&n>=0, pop=days===7?row?.[3]:days===30?row?.[4]:null;
    const stale=at?now-Date.parse(at)>48*3600000:false;
    return {count:measured?n:null,daily:measured?n/days:null,at,stale,
      kind:days<=30?'取得元の国内PSA10集計':'国内PSA10個別実成約（範囲確認済み）',
      status:!measured?days<=30?'取得根拠未確認':'履歴不足・総数算出不可':stale?'古い集計・参考値':'取得済み・参考',
      source:data?.sourceUrl || null,pop:pop?{delta:pop[0],start:data.times[pop[1]],end:data.times[pop[2]],span:pop[3],
        status:pop[4]===0?'近い期間の参考比較':pop[4]===2?'POP減少・訂正等':'期間不一致・部分期間',
        ratio:measured&&!stale&&pop[4]===0&&pop[0]>0?n/pop[0]:null}:null};
  }
  return {listingCounts,stockTrend,variation,variationTone,priceGap,purchaseOfferUrl,purchaseProductUrl,referenceBuy,percent,inRange,offerPrice,referenceMedian,candidateMedian,meanSale,singleGradeSale,atPurchase,efficiency,coverage,observationPeriods,migrateObservationSettings,observation,observationExclusions,observationEconomics,buybackObservationEconomics,meanEfficiencyEconomics,periodEfficiencyAverage,efficiencyUnavailableLabel,buybackSupport,buybackSearch,buybackCurrentStatus,buybackMeanWindows,buybackRatioTone,buybackRatioBoundaries,tradeDemand};
});
