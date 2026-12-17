(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const labels = {pass:'通过',fail:'失败',skip:'待复核',pending_qa:'待 QA 复核',deferred:'延期',pending_fix:'待修复'};
  const resultLabel = (row, value = row.status) => value==='skip'?({not_executed:'未执行',local_fixture_pass:'本地回放通过',timeout:'超时'}[row.kind]||labels.skip):labels[value];
  const isFailure = status => ['fail','pending_fix'].includes(status);
  const schema = 'ai_assistant.cloud_review.v1';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const text = (value, limit, multiline = false) => typeof value === 'string' && value.length <= limit && !(multiline ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/ : /[\u0000-\u001f\u007f-\u009f]/).test(value);
  const time = value => value ? new Date(value).toLocaleString('zh-CN', {hour12:false}) : '未修改';
  const drafts = new Map(); // Unsaved work stays in memory; never persist credentials or drafts.
  let config = null, base = null, state = null, session = null, busy = false, syncing = false, currentEdit = null;
  let configured = false, connected = false, configError = '';
  let auth = null, stale = false, lastSynced = null;
  let sourceStates = [];
  const full = window.AICombinedReport;
  let channel;
  try { channel = new BroadcastChannel('ai-review-report-updates'); } catch { /* polling fallback */ }
  const broadcast = () => channel?.postMessage({report_id:base.identity.report_id});

  function notice(message, error = false) {
    $('status-message').textContent = message; $('problem').textContent=error?message:'';
    $('status-message').classList.toggle('error', error);
  }
  function identityEqual(value, expected = base.identity) {
    return plain(value) && ['report_id','run_id','environment','source_digest'].every(key => value[key] === expected[key]);
  }
  function validOverride(value) {
    if (value === null) return true;
    if (!plain(value) || Object.keys(value).sort().join(',') !== 'business_reason,business_status,failure_categories') return false;
    if (!Object.hasOwn(labels,value.business_status) || !text(value.business_reason,6000,true) || !value.business_reason.trim()) return false;
    if (!Array.isArray(value.failure_categories) || value.failure_categories.length > 20 || !value.failure_categories.every(x => text(x,100) && x.trim())) return false;
    if (new Set(value.failure_categories).size !== value.failure_categories.length) return false;
    return isFailure(value.business_status) || value.failure_categories.length === 0;
  }
  function sameOverride(left, right) {
    if (left === null || right === null) return left === right;
    return left.business_status === right.business_status && left.business_reason === right.business_reason && JSON.stringify(left.failure_categories) === JSON.stringify(right.failure_categories);
  }
  function validateBase(value) {
    if (!plain(value) || !plain(value.identity) || !Array.isArray(value.rows) || !value.rows.length || !plain(value.summary)) throw Error('原始报告格式不正确，已停止连接。');
    const i = value.identity;
    const requestedDigest = window.AgentReviewControls?.embedded && new URLSearchParams(location.search).get('review_digest');
    if (requestedDigest && requestedDigest !== i.source_digest) throw Error('所选用例和复核数据的批次不一致，请重新打开报告。');
    if (document.body.dataset.sourceDigest && document.body.dataset.sourceDigest !== i.source_digest) throw Error('页面与报告数据不是同一批次，请刷新页面后重试；未读取或修改云端。');
    if (!/^review-[a-f0-9]{24}$/.test(i.report_id) || !text(i.run_id,200) || !i.run_id || !['test','pre','prod','combined'].includes(i.environment) || !/^[a-f0-9]{64}$/.test(i.source_digest)) throw Error('原始报告身份无效，已停止连接。');
    const ids = new Set();
    for (const row of value.rows) {
      if (!plain(row) || !text(row.case_id,100) || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(row.case_id) || ids.has(row.case_id) || !['test','pre'].includes(row.source_environment) || !Object.hasOwn(labels,row.status) || !text(row.title,12000,true) || !text(row.reason,100000,true) || !text(row.module,1000,true) || !text(row.scenario,2000,true) || !Array.isArray(row.failure_categories) || !row.failure_categories.every(x=>text(x,1000)) || !(row.latency_ms === null || (Number.isFinite(row.latency_ms) && row.latency_ms >= 0)) || !plain(row.resource_coverage) || !Object.values(row.resource_coverage).every(x=>typeof x==='boolean')) throw Error('原始用例数据无效或编号重复，已停止连接。');
      if (row.display_failure_categories !== undefined && (!Array.isArray(row.display_failure_categories) || !row.display_failure_categories.every(x=>text(x,1000)))) throw Error('原始问题分类无效。');
      ids.add(row.case_id);
    }
    const sources = value.review_sources || [];
    if (!Array.isArray(sources) || sources.length > 64) throw Error('复核来源配置无效。');
    const sourceIds = new Set();
    for (const source of sources) {
      const identity = source?.identity;
      if (!plain(source) || source.schema !== 'ai_assistant.review_source.v1' || !plain(identity) ||
          !/^review-[a-f0-9]{24}$/.test(identity.report_id) || identity.report_id === i.report_id || sourceIds.has(identity.report_id) ||
          !text(identity.run_id,200) || !identity.run_id || !['test','pre','combined'].includes(identity.environment) ||
          !/^[a-f0-9]{64}$/.test(identity.source_digest) || !/^https:\/\/anna0715\.github\.io\/(?:Agent_report(?:_pre)?\/|Agent_Ealuation_tests_reports\/reports\/(?:test|pre)\/review-[a-f0-9]{24}\/)/.test(source.url || '') ||
          !Array.isArray(source.case_ids) || !source.case_ids.length || source.case_ids.some(id=>!text(id,100)) ||
          new Set(source.case_ids).size !== source.case_ids.length || !Array.isArray(source.eligible_case_ids) ||
          new Set(source.eligible_case_ids).size !== source.eligible_case_ids.length || !plain(source.original_results) ||
          !/^[a-f0-9]{64}$/.test(source.evidence_digest || '')) throw Error('复核来源身份或证据绑定无效。');
      const sourceCases = new Set(source.case_ids);
      for (const id of source.eligible_case_ids) {
        const original = source.original_results[id];
        if (!ids.has(id) || !sourceCases.has(id) || !plain(original) || !Object.hasOwn(labels,original.status) ||
            !text(original.reason,100000,true) || !Array.isArray(original.failure_categories) ||
            !original.failure_categories.every(category=>text(category,1000)) ||
            !(original.task_completion_rate === null || Number.isFinite(original.task_completion_rate) && original.task_completion_rate >= 0 && original.task_completion_rate <= 100))
          throw Error('复核来源的用例范围或原始结果无效。');
      }
      if(source.deferred_case_ids!==undefined){
        if(!Array.isArray(source.deferred_case_ids)||new Set(source.deferred_case_ids).size!==source.deferred_case_ids.length||!plain(source.deferred_original_results))throw Error('延期复核来源配置无效。');
        for(const id of source.deferred_case_ids){
          const original=source.deferred_original_results[id];
          if(!ids.has(id)||!sourceCases.has(id)||!plain(original)||!Object.hasOwn(labels,original.status)||!text(original.reason,100000,true)||!Array.isArray(original.failure_categories)||!original.failure_categories.every(category=>text(category,1000))||!(original.task_completion_rate===null||Number.isFinite(original.task_completion_rate)&&original.task_completion_rate>=0&&original.task_completion_rate<=100))throw Error('延期复核的用例绑定无效。');
        }
      }
      if(source.resolved_reviews!==undefined){
        if(!plain(source.resolved_reviews))throw Error('来源复核的补证记录无效。');
        for(const [id,resolution] of Object.entries(source.resolved_reviews)){
          if(!sourceCases.has(id)||!plain(resolution)||!integer(resolution.case_version)||resolution.case_version===0||!validOverride(resolution.override)||resolution.override===null||!text(resolution.updated_by,128)||!resolution.updated_by||!text(resolution.updated_at,100)||!Number.isFinite(Date.parse(resolution.updated_at)))throw Error('来源复核的补证版本无效。');
        }
      }
      if(source.workflow_case_ids!==undefined){
        if(!Array.isArray(source.workflow_case_ids)||new Set(source.workflow_case_ids).size!==source.workflow_case_ids.length||!plain(source.workflow_original_results))throw Error('人工复核流程的来源配置无效。');
        for(const id of source.workflow_case_ids){
          const original=source.workflow_original_results[id];
          if(!ids.has(id)||!sourceCases.has(id)||!plain(original)||!Object.hasOwn(labels,original.status)||!text(original.reason,100000,true)||!Array.isArray(original.failure_categories)||!original.failure_categories.every(category=>text(category,1000))||!(original.task_completion_rate===null||Number.isFinite(original.task_completion_rate)&&original.task_completion_rate>=0&&original.task_completion_rate<=100))throw Error('人工复核流程的业务请求绑定无效。');
        }
      }
      sourceIds.add(identity.report_id);
    }
    return value;
  }
  function validateConfig(value) {
    if (!plain(value)) throw Error('配置文件格式不正确。');
    if (value.report_id !== base.identity.report_id || value.source_digest !== base.identity.source_digest) throw Error('配置与原始报告身份不一致，已停止连接。');
    if (!value.project_url || !value.publishable_key) throw Error('尚未配置 Supabase。请提供 Project URL 和 Publishable Key（或 anon key），由管理员初始化数据库及报告授权。无需提供管理员密钥或数据库密码。');
    if (typeof value.project_url !== 'string' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(value.project_url)) throw Error('Project URL 必须是官方 https://项目标识.supabase.co 地址。');
    const key = value.publishable_key;
    let allowed = typeof key === 'string' && key.length < 10000 && /^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key);
    if (!allowed && typeof key === 'string' && key.length < 10000 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
      try { const segment = key.split('.')[1]; const payload = JSON.parse(atob(segment.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(segment.length/4)*4,'='))); allowed = payload.role === 'anon'; } catch { allowed = false; }
    }
    if (!allowed) throw Error('只允许 Publishable Key 或 role=anon 的旧版公开密钥。禁止放入 secret / service_role 管理员密钥。');
    return {...value,project_url:value.project_url.replace(/\/$/,'')};
  }
  function validateSnapshot(value, identity = base.identity, caseIds = base.rows.map(row=>row.case_id)) {
    if (!plain(value) || value.schema !== schema || !identityEqual(value.identity,identity) || !integer(value.revision) || !Array.isArray(value.cases) || !Array.isArray(value.history)) throw Error('云端快照身份或格式不匹配；未应用任何更改。');
    if (!plain(value.current_actor) || !session || value.current_actor.id !== session.userId || !text(value.current_actor.name,254) || !['reviewer','viewer'].includes(value.current_actor.role)) throw Error('云端返回的账号身份或权限无效；已拒绝操作。');
    const ids = new Set(caseIds), seen = new Set();
    for (const row of value.cases) {
      if (!plain(row) || !ids.has(row.case_id) || seen.has(row.case_id) || !integer(row.version) || row.version > value.revision || !validOverride(row.override) || !(row.updated_by === null || text(row.updated_by,128)) || !(row.updated_at === null || (text(row.updated_at,100) && Number.isFinite(Date.parse(row.updated_at))))) throw Error('云端用例数据不完整或无效；未应用任何更改。');
      seen.add(row.case_id);
    }
    if (seen.size !== ids.size) throw Error('云端用例集合与原始报告不一致；未应用任何更改。');
    if (value.history.length !== value.revision) throw Error('云端审计记录不完整；未应用任何更改。');
    let prior = 0;
    const latest = new Map(), versions = new Map();
    for (const item of value.history) {
      if (!plain(item) || !integer(item.revision) || item.revision !== prior+1 || item.revision > value.revision || !ids.has(item.case_id) || !text(item.actor,128) || !item.actor || !text(item.actor_name,254) || !text(item.at,100) || !Number.isFinite(Date.parse(item.at)) || !validOverride(item.before) || !validOverride(item.after)) throw Error('云端审计记录无效；未应用任何更改。');
      if (!sameOverride(item.before, latest.get(item.case_id)?.after ?? null)) throw Error('云端审计记录前后结果不连续；未应用任何更改。');
      latest.set(item.case_id,item); versions.set(item.case_id,(versions.get(item.case_id)||0)+1);
      prior = item.revision;
    }
    for (const row of value.cases) {
      const item = latest.get(row.case_id);
      if (row.version !== (versions.get(row.case_id)||0) || !sameOverride(row.override,item?.after ?? null) || row.updated_by !== (item?.actor ?? null) || row.updated_at !== (item?.at ?? null)) throw Error('云端当前结果与完整审计记录不一致；未应用任何更改。');
    }
    // Keep only the documented public review fields; unexpected response fields
    // must never leak into a downloaded snapshot.
    return {
      schema:value.schema,identity:{report_id:identity.report_id,run_id:identity.run_id,environment:identity.environment,source_digest:identity.source_digest},revision:value.revision,
      current_actor:{id:value.current_actor.id,name:value.current_actor.name,role:value.current_actor.role},
      cases:value.cases.map(row=>({case_id:row.case_id,version:row.version,override:row.override,updated_by:row.updated_by,updated_at:row.updated_at})),
      history:value.history.map(item=>({revision:item.revision,case_id:item.case_id,actor:item.actor,actor_name:item.actor_name,at:item.at,before:item.before,after:item.after}))
    };
  }
  function effectiveRows() {
    if (!base) return [];
    const byId = new Map((state?.cases || []).map(row => [row.case_id,row]));
    const inherited = new Map();
    sourceStates.forEach((snapshot,index)=>{
      const source=base.review_sources[index], eligible=new Set(source.eligible_case_ids),deferred=new Set(source.deferred_case_ids||[]),workflow=new Set(source.workflow_case_ids||[]);
      const names=new Map(snapshot.history.map(item=>[item.actor,item.actor_name]));
      for(const row of snapshot.cases)if((eligible.has(row.case_id)||deferred.has(row.case_id)||workflow.has(row.case_id))&&row.version>0){
        const resolved=source.resolved_reviews?.[row.case_id];
        if(resolved&&row.version===resolved.case_version&&sameOverride(row.override,resolved.override)&&row.updated_by===resolved.updated_by&&row.updated_at===resolved.updated_at)continue;
        const previous=inherited.get(row.case_id);
        if(!previous||Date.parse(row.updated_at)>Date.parse(previous.row.updated_at))inherited.set(row.case_id,{row,source,snapshot,workflowOnly:!eligible.has(row.case_id),sameRequest:workflow.has(row.case_id),sameCase:deferred.has(row.case_id),name:names.get(row.updated_by)||'已授权复核员'});
      }
    });
    return base.rows.map(original => {
      const remote = byId.get(original.case_id), override = remote?.override;
      const raw=original.original_ai_review||original;
      const restored=remote?.version>0&&override===null?raw:original;
      const status = override?.business_status || restored.status;
      const row = {...original,original_status:raw.status,original_reason:raw.reason,status,reason:override?.business_reason || restored.reason,failure_categories:override?.failure_categories || (base.failure_taxonomy?restored.failure_categories:restored.display_failure_categories || restored.failure_categories),task_completion_rate:override?(status==='pass'?100:isFailure(status)?0:null):restored.task_completion_rate,version:remote?.version ?? 0,updated_by:remote?.updated_by || null,updated_at:remote?.updated_at || null,override:override || null};
      const prior=inherited.get(original.case_id);
      // A saved current-batch review or reset takes precedence over the prior batch.
      if(prior&&(!remote||remote.version===0||Date.parse(prior.row.updated_at)>Date.parse(remote.updated_at))){
        const saved=prior.row.override, queue=prior.sameRequest&&['skip','pending_qa','pending_fix'].includes(saved?.business_status),deferred=prior.sameCase&&saved?.business_status==='deferred';
        const released=prior.workflowOnly&&!queue&&!deferred;
        const result=released?(prior.sameRequest?prior.source.workflow_original_results[original.case_id]:prior.source.deferred_original_results[original.case_id]):saved?{status:saved.business_status,reason:saved.business_reason,failure_categories:saved.failure_categories,task_completion_rate:saved.business_status==='pass'?100:isFailure(saved.business_status)?0:null}:prior.source.original_results[original.case_id];
        Object.assign(row,result,{updated_by:prior.row.updated_by,updated_at:prior.row.updated_at,inherited_override:released?null:saved,
          review_reuse:{mode:'live_source',source_report_id:prior.source.identity.report_id,source_url:prior.source.url,
            revision:prior.snapshot.revision,case_version:prior.row.version,actor:prior.row.updated_by,actor_name:prior.name,
            reviewed_at:prior.row.updated_at,source_reset:saved===null,source_deferral_released:released&&!prior.sameRequest,source_workflow_released:released&&prior.sameRequest,source_same_request_workflow:prior.workflowOnly&&queue,inheritance_chain:original.review_reuse||null}});
      }
      return full?.projectRow?full.projectRow(row,base):row;
    });
  }
  const canWrite = () => connected && !stale && session && state?.current_actor.role === 'reviewer' && document.body.dataset.reviewMode !== 'read';
  function controls() {
    $('login-submit').disabled = busy || !configured;
    $('login-email').disabled = busy || !configured;
    $('login-password').disabled = busy || !configured;
    $('logout').disabled = busy;
    $('refresh').disabled = busy || !connected;
    $('export-snapshot').disabled = busy || !connected;
    for (const el of document.querySelectorAll('[data-edit-case], [data-case-status-select]')) {
      const disabled = busy;
      if (el.disabled !== disabled) el.disabled = disabled;
    }
    for (const id of ['edit-save','edit-refresh','edit-status','edit-categories']) $(id).disabled = busy || !canWrite();
    $('edit-reason').disabled = busy || !canWrite() || $('edit-status').value === 'reset';
    $('edit-cancel').disabled = busy;
    $('login-form').hidden = connected;
    $('signed-in').hidden = !connected;
    $('connection-badge').textContent = connected ? stale ? '同步异常 · 显示上次确认版本' : `已连接真实云端 · ${lastSynced?time(lastSynced):''}` : configured ? '未登录云端 · 原始快照' : '云端尚未配置';
    $('connection-badge').classList.toggle('connected',connected);
    document.dispatchEvent(new CustomEvent('agent-review:busy',{detail:{busy}}));
  }
  function preserveDraft() {
    if (!currentEdit) return;
    drafts.set(`${currentEdit.actor_id}:${currentEdit.case_id}`, {...currentEdit,status:$('edit-status').value,reason:$('edit-reason').value,categories:$('edit-categories').value});
  }
  function expire() {
    preserveDraft();
    session = null; state = null; sourceStates = []; connected = false;
    if ($('edit-dialog').open) $('edit-dialog').close();
    currentEdit = null;
    render();
  }
  function requireSession() {
    if (!session || (auth ? !auth.authenticated : session.expiresAt <= Date.now())) { expire(); throw Error('登录已过期。未提交草稿仍在此页面内存中，请重新登录同一账号后继续。不要刷新页面。'); }
  }
  async function request(path, payload, authenticated = true) {
    if (!configured) throw Error('尚未完成云端配置；没有发出云端请求。');
    if (authenticated) requireSession();
    if (authenticated && auth) return auth.request(path,payload);
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(),30000);
    try {
      const headers = {'Content-Type':'application/json',apikey:config.publishable_key};
      if (authenticated) headers.Authorization = `Bearer ${session.accessToken}`;
      const response = await fetch(config.project_url + path, {method:payload === undefined?'GET':'POST',headers,credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',redirect:'error',signal:controller.signal,body:payload === undefined?undefined:JSON.stringify(payload)});
      if (response.status === 204 && response.ok) return null;
      let result; try { result = await response.json(); } catch { throw Error('云端响应不是有效 JSON。操作结果尚未确认，请先拉取最新结果核对。'); }
      if (!response.ok) {
        const conflict = response.status === 409 || (result?.code === 'P0001' && result?.message === 'VERSION_CONFLICT');
        const sourceMismatch = result?.code === 'P0001' && result?.message === 'SOURCE_MISMATCH';
        const error = Error(conflict ? '版本冲突：另一位复核员已修改此用例。草稿已保留，请核对最新结果后明确提交。' : sourceMismatch ? '云端与原始报告的数据指纹不一致，已拒绝操作。请联系管理员核对报告批次。' : response.status === 401 ? authenticated ? '登录已失效，草稿已保留。请重新登录同一账号。' : '登录失败，请核对邮箱、密码及账号是否已启用。' : response.status === 403 ? '当前账号没有本报告的访问或修改权限，请联系管理员授权。' : response.status === 404 ? '云端报告或复核接口未初始化，请联系管理员核对配置。' : response.status === 429 ? '请求过于频繁，请稍后重试；不会自动重复提交。' : !authenticated ? '登录失败，请核对邮箱、密码及账号是否已启用。' : '云端操作未完成。请核对配置、权限和服务状态；不会回退到模拟数据。');
        error.status = conflict ? 409 : response.status;
        if ((response.status === 401 || response.status === 403) && authenticated) expire();
        throw error;
      }
      return result;
    } catch (error) {
      if (error.name === 'AbortError' || error instanceof TypeError) throw Error('无法确认云端操作结果（网络异常或超时）。草稿已保留；先拉取最新结果核对，不要直接重复提交。');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function operation(callback) {
    if (busy) return;
    busy = true; controls();
    try { await callback(); } catch(error) {
      stale=true;
      if(!base)document.dispatchEvent(new CustomEvent('agent-report:startup-error',{detail:error.message}));
      render();notice(error.message,true);
    }
    finally { busy = false; controls(); resumeReview(); }
  }
  function accept(value) {
    let validated, sources;
    try {
      const configuredSources=base.review_sources||[];
      validated = validateSnapshot(configuredSources.length?value.current:value);
      sources=configuredSources.map((source,index)=>validateSnapshot(value.sources[index],source.identity,source.case_ids));
      if(sources.some((source,index)=>sourceStates[index]&&source.revision<sourceStates[index].revision))throw Error('复核来源返回旧版本，已拒绝回退。');
    }
    catch(error) { if(auth)auth.clear('云端快照校验失败，已停止连接。');else expire(); throw error; }
    if (state && validated.revision < state.revision) throw Error('云端返回旧版本快照，已拒绝回退；请联系管理员核对。');
    const changed = !connected || stale || JSON.stringify(state) !== JSON.stringify(validated) || JSON.stringify(sourceStates) !== JSON.stringify(sources);
    state = validated; sourceStates = sources; connected = true; stale = false; lastSynced = new Date().toISOString();
    if (changed) render(); else controls();
  }
  const snapshot = async () => {
    const sources=base.review_sources||[];
    const values=await Promise.all([base.identity,...sources.map(source=>source.identity)].map(identity=>request('/rest/v1/rpc/ai_review_snapshot',{p_report_id:identity.report_id,p_source_digest:identity.source_digest})));
    return sources.length?{current:values[0],sources:values.slice(1)}:values[0];
  };
  function renderAudit() {
    if(!state){
      $('audit-count').textContent='';
      $('audit-list').innerHTML='<li>登录并获得报告访问授权后，可读取云端修改记录。</li>';
      return;
    }
    const batches=[{snapshot:state,identity:base.identity,url:null},...sourceStates.map((snapshot,index)=>({snapshot,identity:base.review_sources[index].identity,url:base.review_sources[index].url}))];
    const events=batches.flatMap(batch=>batch.snapshot.history.map(item=>({item,batch})));
    events.sort((left,right)=>Date.parse(right.item.at)-Date.parse(left.item.at)||right.item.revision-left.item.revision||left.batch.identity.report_id.localeCompare(right.batch.identity.report_id));
    const prior=events.length-state.history.length;
    $('audit-count').textContent=sourceStates.length?`${events.length} 条修订记录（本批次 ${state.history.length} 条，原批次 ${prior} 条）`:`${state.history.length} 条记录`;
    $('audit-list').innerHTML=events.length?events.map(({item,batch})=>{
      const row=base.rows.find(row=>row.case_id===item.case_id),target=row?`#${full?full.anchor(row):row.case_id}`:`${batch.url||''}#failure-${batch.identity.environment}-${item.case_id}`;
      const origin=batch.url?`<a href="${esc(batch.url)}" target="_blank" rel="noopener">${esc(batch.identity.run_id)}</a>`:'当前批次';
      return `<li data-audit-report="${esc(batch.identity.report_id)}" data-audit-revision="${item.revision}" data-audit-case="${esc(item.case_id)}"><strong>${esc(item.actor_name)}</strong> · <a href="${esc(target)}">${esc(item.case_id)}</a> · ${esc(labels[item.before?.business_status]||'初始状态')} → ${esc(labels[item.after?.business_status]||'恢复原判')} <time datetime="${esc(item.at)}">${esc(time(item.at))}</time><small>${origin} · r${item.revision} · ${esc(item.after?.business_reason||'移除人工覆盖；原始判定恢复，历史记录保留。')}</small></li>`;
    }).join(''):'<li>尚无人工复核修改。</li>';
  }
  let current=location.hash.slice(1), filter='', pending=null;
  const noQuestion=r=>!r.turns.length, missing=r=>r.turns.some(t=>t.a===null);
  const kinds={'': ['全部',()=>true], asked:['已发问',r=>!noQuestion(r)], missing:['有未回答轮次',missing], none:['无提问',noQuestion]};
  const account=$('account-dialog');
  const action=()=>{if (!account.open) account.showModal()};
  $('account').onclick=action;
  $('close-account').onclick=()=>{pending=null;account.close()};
  account.oncancel=()=>{pending=null};
  $('close-edit').onclick=()=>$('edit-cancel').click();
  function chooseReview(id,status){
    if(canWrite())return openEdit(id,status);
    pending=[id,status];action();
    if(connected)notice(stale?'请先刷新复核记录。':'当前账号为只读账号。',true);
  }
  function resumeReview(){
    if(!pending||!connected||!account.open)return;
    if(!canWrite()){notice(stale?'请先刷新复核记录。':'当前账号为只读账号。',true);return;}
    const choice=pending;pending=null;account.close();openEdit(...choice);
  }
  const choices=(value)=>Object.entries({...labels,reset:'恢复初始状态'}).map(([k,v])=>`<option value="${k}" ${k===value?'selected':''}>${v}</option>`).join('');
  function render(){
    if(!base){controls();return;}
    const rows=effectiveRows(),s=base.summary;
    $('account').textContent=connected?'复核账号':'复核登录';
    $('actor-label').textContent=state?`${state.current_actor.name} · ${canWrite()?'复核员':'只读'}`:'';
    $('sync').hidden=!connected;
    if($('filter-module').options.length===1){
      for(const mod of [...new Set(rows.map(r=>r.module))].sort((a,b)=>a.localeCompare(b,'zh-CN'))) $('filter-module').add(new Option(mod,mod));
      for(const [id,label] of Object.entries(labels)) $('filter-status').add(new Option(label,id));
    }
    $('stats').innerHTML=`<span><b>${s.asked}</b> 条已发问</span><span><b>${s.sent}</b> 轮提问</span><span><b>${s.answered}</b> 轮有回答</span><span><b>${s.missing}</b> 轮未收到回答</span><span><b>${rows.filter(r=>r.status==='skip').length}</b> 条待复核</span>`;
    renderAudit();renderCases();controls();
  }
  function renderCases(){
    if(!base)return;
    const all=effectiveRows(),q=$('search').value.trim().toLowerCase(),status=$('filter-status').value,mod=$('filter-module').value;
    const filtered=all.filter(r=>(!mod||r.module===mod)&&(!status||r.status===status)&&(!q||[r.case_id,r.module,r.title,r.reason,...r.turns.flatMap(t=>[t.q,t.a])].join(' ').toLowerCase().includes(q)));
    const rows=filtered.filter(kinds[filter][1]);
    $('groups').innerHTML=Object.entries(kinds).map(([k,[label,test]])=>`<button data-kind="${k}" aria-pressed="${filter===k}">${label} <b>${filtered.filter(test).length}</b></button>`).join('');
    const row=rows.find(r=>r.case_id===current)||rows[0];current=row?.case_id||'';
    const list=$('cases'),top=list.scrollTop;
    list.innerHTML=rows.map(r=>`<button class="entry" data-id="${r.case_id}" aria-current="${r===row}"><small><b>${esc(r.case_id)}</b><span class="${esc(r.status)}">${esc(resultLabel(r))}</span></small><strong>${esc(r.title)}</strong><small>${esc(r.module)} · ${noQuestion(r)?'无提问':r.turns.length+' 轮'}${missing(r)?' · 有未回答轮次':''}</small></button>`).join('')||'<p class="empty">没有符合条件的用例</p>';
    list.scrollTop=top;
    const detail=$('detail'),prev=detail.dataset.id===current?detail.scrollTop:0;
    detail.dataset.id=current;
    detail.innerHTML=row?`<div class="rb-detail-meta"><select class="rb-review-status ${row.status}" aria-label="复核状态" data-case-status-select="${row.case_id}">${choices(row.status)}</select><b>${row.case_id}</b><span>${esc(row.module)}</span></div><h2>${esc(row.title)}</h2>`+
      (row.override?`<div class="note">${esc(row.reason)} · ${esc(state.history.findLast(x=>x.case_id===row.case_id)?.actor_name)} · ${esc(time(row.updated_at))}</div>`:'')+
      (noQuestion(row)?'<p class="note">本条用例没有可发送的问题，未发问。</p>':row.turns.map((t,i)=>`<section><h3>第 ${i+1} 轮</h3><div class="question"><b>问题</b><div>${esc(t.q)}</div></div>${t.a===null?'<p class="missing">本轮已发问，未收到 Agent 回答。</p>':`<div class="answer"><b>${i===row.turns.length-1?'AI助手最终输出':'AI助手本轮输出'}</b><div>${esc(t.a)}</div></div>`}</section>`).join('')):'';
    detail.scrollTop=prev;
    if(row){const e=list.querySelector('[aria-current="true"]');if(e.offsetTop<list.scrollTop||e.offsetTop+e.offsetHeight>list.scrollTop+list.clientHeight)list.scrollTop=e.offsetTop;}
    controls();
  }
  function focusRow(id){current=id;renderCases();if(current)history.replaceState(null,'','#'+current);if(innerWidth<=760)$('detail').scrollIntoView({block:'start'});}
  $('cases').onclick=e=>{const b=e.target.closest('[data-id]');if(b)focusRow(b.dataset.id)};
  $('groups').onclick=e=>{const b=e.target.closest('[data-kind]');if(b){filter=b.dataset.kind;current='';renderCases()}};
  for(const id of ['filter-module','filter-status','search'])$(id).oninput=()=>{current='';renderCases()};
  $('reset-filters').onclick=()=>{for(const id of ['search','filter-module','filter-status'])$(id).value='';filter='';current='';renderCases()};
  $('audit-list').onclick=e=>{const a=e.target.closest('a');if(a){e.preventDefault();account.close();$('reset-filters').click();focusRow(a.hash.slice(1))}};
  function originalAndCurrent(row) {
    $('edit-original').textContent = `${resultLabel(row,row.original_status)}：${row.original_reason}`;
    $('edit-current').textContent = `${resultLabel(row)} · v${row.version}\n${row.reason}`;
    $('edit-version').textContent = `草稿基于 v${currentEdit.base_version}`;
  }
  function formMode() {
    $('edit-reason').required = $('edit-status').value !== 'reset';
    $('categories-field').hidden = !isFailure($('edit-status').value);
    controls();
  }
  function openEdit(id, selectedStatus = null) {
    if (busy || !canWrite()) return;
    try { requireSession(); } catch(error) { notice(error.message,true); return; }
    const row = effectiveRows().find(item=>item.case_id===id); if (!row) return;
    currentEdit = {case_id:id,base_version:row.version,actor_id:session.userId};
    $('edit-title').textContent = window.AgentReviewControls?.embedded ? '人工复核 · '+id : id+' · 人工复核';
    $('edit-question').textContent = row.title;
    $('edit-status').querySelector('option[value="skip"]').textContent = resultLabel(row,'skip');
    $('edit-status').value = row.status; $('edit-reason').value = ''; $('edit-categories').value = row.failure_categories.filter(value=>value!=='不稳定').join('，');
    $('edit-feedback').textContent = ''; $('edit-refresh').hidden = true;
    const draft = drafts.get(`${session.userId}:${id}`);
    if (draft) {
      currentEdit.base_version = draft.base_version;
      $('edit-status').value = draft.status; $('edit-reason').value = draft.reason; $('edit-categories').value = draft.categories;
      $('edit-feedback').textContent = '已恢复当前页面内存中的未提交草稿。';
      if (row.version!==draft.base_version) { $('edit-feedback').textContent += ' 云端版本已变化，请先查看最新版本。'; $('edit-refresh').hidden = false; }
    }
    if (Object.hasOwn(labels,selectedStatus) || selectedStatus==='reset') $('edit-status').value = selectedStatus;
    originalAndCurrent(row); formMode(); $('edit-dialog').showModal();
    if (selectedStatus !== null) preserveDraft();
  }
  $('login-form').onsubmit = event => {
    event.preventDefault(); if (busy || !configured) return;
    const email = $('login-email').value.trim(), password = $('login-password').value;
    $('login-password').value = '';
    operation(async()=>{
      session = null; state = null; sourceStates = []; connected = false; render();
      try {
        if (auth) {
          await auth.login(email,password); session=auth;
          accept(await snapshot()); broadcast();
          notice(`已连接云端 r${state.revision}；${auth.persistent?'本浏览器最多记住登录48小时。':'仅本页保留登录。'}`);
          return;
        }
        const loginResult = await request('/auth/v1/token?grant_type=password',{email,password},false);
        if (!plain(loginResult) || typeof loginResult.access_token!=='string' || !loginResult.access_token || !plain(loginResult.user) || !text(loginResult.user.id,128) || !loginResult.user.id || !Number.isFinite(loginResult.expires_in) || loginResult.expires_in<=0) throw Error('登录响应无效；没有建立云端连接。');
        session = {accessToken:loginResult.access_token,userId:loginResult.user.id,expiresAt:Date.now()+loginResult.expires_in*1000};
        const user = await request('/auth/v1/user');
        if (!plain(user) || user.id!==session.userId) throw Error('无法验证登录身份；没有建立云端连接。');
        const value = await snapshot();
        // Do not carry another account's cached result into a newly authenticated view.
        if (state?.current_actor.id!==session.userId) state = null;
        accept(value);
        notice(`已连接真实云端，报告版本 r${state.revision}。${canWrite()?'保存会写入真实云端，并记录你的登录身份。':'当前账号只有查看权限，不能保存修改。'}`);
      } catch(error) { session = null; connected = false; render(); throw error; }
    });
  };
  $('logout').onclick = () => operation(async()=>{
    preserveDraft();
    if (auth) { await auth.logout(); expire(); broadcast(); notice('已退出登录，云端结果已从页面移除，恢复原始快照。'); return; }
    let revoked = false;
    try { await request('/auth/v1/logout',{}); revoked = true; } catch { /* Always clear the in-memory session even if server logout is unavailable. */ }
    session = null; state = null; sourceStates = []; connected = false; currentEdit = null;
    $('login-password').value = ''; render();
    notice(revoked?'已退出登录，页面内的登录凭据已清除。未提交草稿仅保留在此页面内存中。':'已清除本页面登录凭据。云端退出未确认，其他已登录窗口可能仍有效。');
  });
  $('edit-form').onsubmit = event => {
    event.preventDefault(); if (!currentEdit || busy || !canWrite()) return;
    const status = $('edit-status').value, reason = $('edit-reason').value.trim();
    const override = status==='reset'?null:{business_status:status,business_reason:reason,failure_categories:isFailure(status)?[...new Set($('edit-categories').value.split(/[,，、\n]/).map(x=>x.trim()).filter(Boolean))]:[]};
    if(override&&base.failure_taxonomy&&full?.normalizeCategories){
      override.failure_categories=full.normalizeCategories(override.failure_categories,base);
      if(override.failure_categories.includes('未分类')){
        $('edit-feedback').textContent='失败分类请使用：防御性回答、数据缺失、表达错误、执行失败、事实不符；不稳定由两轮实测自动标记。';return;
      }
    }
    if (!validOverride(override)) { $('edit-feedback').textContent = '请填写有效理由（最多 6000 字）；失败分类最多 20 项，每项不超过 100 字。'; return; }
    preserveDraft();
    const edit = {...currentEdit};
    operation(async()=>{
      try {
        const result = await request('/rest/v1/rpc/ai_review_save',{p_report_id:base.identity.report_id,p_source_digest:base.identity.source_digest,p_case_id:edit.case_id,p_base_version:edit.base_version,p_override:override});
        accept(base.review_sources?.length?{current:result,sources:sourceStates}:result);
        drafts.delete(`${edit.actor_id}:${edit.case_id}`);
        $('edit-dialog').close(); currentEdit = null;
        broadcast();
        document.dispatchEvent(new CustomEvent('agent-review:saved',{detail:{case_id:edit.case_id,revision:state.revision}}));
        notice(`已保存到真实云端 r${state.revision}。本页已更新；已登录的主报告自动同步通过率、失败原因、分类与资源摊销成本。`);
      } catch(error) {
        const message = error.message;
        $('edit-feedback').textContent = message;
        $('edit-refresh').hidden = !(session && currentEdit);
        notice(message,true);
      }
    });
  };
  $('edit-refresh').onclick = () => operation(async()=>{
    if (!currentEdit) return;
    accept(await snapshot());
    const row = effectiveRows().find(item=>item.case_id===currentEdit.case_id);
    if (!row) throw Error('当前用例不属于此报告。');
    currentEdit.base_version = row.version; originalAndCurrent(row); preserveDraft();
    $('edit-feedback').textContent = '已读取最新版本，草稿未改变。请核对上方最新结果，确认后再点击保存；不会自动提交。';
    $('edit-refresh').hidden = true;
  });
  $('edit-cancel').onclick = () => { if (!busy) { preserveDraft(); $('edit-dialog').close(); currentEdit = null; } };
  $('edit-dialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();else{preserveDraft();currentEdit=null;}});
  $('edit-status').onchange = () => {formMode();preserveDraft();};
  for (const id of ['edit-reason','edit-categories']) $(id).oninput = preserveDraft;
  document.addEventListener('click', event => {const button=event.target.closest('[data-edit-case]');if(button)openEdit(button.dataset.editCase);});
  document.addEventListener('change', event => {
    const select=event.target.closest('[data-case-status-select]');
    if (!select) return;
    const selected=select.value, row=effectiveRows().find(item=>item.case_id===select.dataset.caseStatusSelect);
    if (!row) return;
    // The header always shows the saved verdict; the proposed status is a dialog draft.
    select.value=row.status;
    chooseReview(row.case_id,selected);
  });
  $('refresh').onclick = () => operation(async()=>{accept(await snapshot());notice(`已读取真实云端最新版本 r${state.revision}，并更新本页报告总结。`);});
  $('export-snapshot').onclick = () => operation(async()=>{
    accept(await snapshot());
    const blob = new Blob([JSON.stringify(state,null,2)+'\n'],{type:'application/json'}), url=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=url;link.download=`cloud-review-${base.identity.report_id.replace(/[^a-zA-Z0-9_-]/g,'_')}-r${state.revision}.json`;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    notice(`已下载云端 r${state.revision} 快照（不含登录凭据）。这是备份，不代表已同步到本地或生成报告。`);
  });
  window.addEventListener('beforeunload',event=>{if(busy||drafts.size){event.preventDefault();event.returnValue='';}});
  operation(async()=>{
    const localJson = async file => {const response=await fetch(new URL(file,new URL(document.body.dataset.reviewAssets||'./',document.baseURI)),{credentials:'omit',cache:'no-store',redirect:'error'});if(!response.ok)throw Error('无法读取 '+file+'；请通过 HTTP(S) 打开部署后的页面。');return response.json();};
    const [rawBase,rawConfig]=await Promise.all([localJson('./report-base.json'),localJson('./config.json')]);
    base=validateBase(rawBase);
    try {config=validateConfig(rawConfig);configured=true;$('config-state').textContent='使用已配置的 Supabase 项目。请以管理员授予本报告权限的账号登录。';}
    catch(error){configured=false;configError=error.message;$('config-state').textContent=configError;}
    render();notice(configured?'原始报告已加载。尚未登录，也没有读取或修改云端数据。':configError,!configured);
    if (configured && window.AIReviewSession) {
      auth = new window.AIReviewSession(config,{onInvalidated:message=>{expire();notice(message,true);}});
      if (await auth.restore()) {session=auth;accept(await snapshot());notice(`已恢复授权登录，已同步云端 r${state.revision}。`);}
    }
  });
  async function synchronize() {
    if(!configured||busy||syncing||document.hidden||$('edit-dialog').open) return;
    syncing=true;
    try {
      if(auth&&!auth.authenticated){if(!await auth.restore())return;session=auth;}
      if(!session)return;
      const previousState=state,previousSession=session,previousRevision=state?.revision,wasStale=stale;
      const value=await snapshot();
      // A foreground save/refresh or another login supersedes this in-flight read.
      if(session!==previousSession||busy||state!==previousState) return;
      accept(value);
      if(wasStale||previousRevision!==state.revision)notice(`已同步云端 r${state.revision}，本批复核记录已更新。`);
    } catch(error) {
      stale=true;render();notice(`同步未完成：${error.message} 当前显示上次确认的数据，不保证最新。`,true);
    } finally {syncing=false;controls();}
  }
  if(channel)channel.onmessage=event=>{if([base?.identity.report_id,...(base?.review_sources||[]).map(source=>source.identity.report_id)].includes(event.data?.report_id))synchronize();};
  window.setInterval(synchronize,5000);
  window.addEventListener('focus',synchronize);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)synchronize();});
})();
