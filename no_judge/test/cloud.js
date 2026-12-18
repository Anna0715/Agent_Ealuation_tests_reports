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
  const caseSessions={"AA-AGENT-EVAL-013":{"cs_2734ef2c-0fbb-4d31-8bf9-4ed6b67376a3":[1,2,3,4,5,6,7,8,9,10]},"AA-AIN-TEST-022":{"cs_366ef5b1-da38-4055-bf8b-b1f203dd6a68":[1]},"AA-AUTO-TEST-002":{"cs_aca8c9c4-c9aa-432b-9bfb-33f9664899ae":[1,2]},"AA-AUTO-TEST-009":{"cs_6d8b9152-4a04-498f-9200-d543236e9d7e":[1,2]},"AA-CAL-TEST-005":{"cs_ef7e46a6-184e-4e10-b6cd-da9f0ef1a6bd":[1,2]},"AA-CAL-TEST-007":{"cs_b2769c14-7aa2-45b6-9685-ca0cd8a63188":[1,2]},"AA-CAL-TEST-008":{"cs_7fc78ae4-6eec-46b1-b757-0c6c05faacae":[1,2]},"AA-CAL-TEST-017":{"cs_9011423a-8ad3-49d0-8e00-ae017ad7b474":[1,2]},"AA-CAL-TEST-018":{"cs_d27935ec-08ff-4866-ab3c-863f0ce10aa5":[1,2]},"AA-CAL-TEST-020":{"cs_ca638b57-db04-43a9-9b73-bad045779c90":[1,2]},"AA-FU-013":{"cs_43ea7e91-2256-4cbf-8130-9a55eac70171":[1]},"AA-QAP-003":{"cs_61f21663-cb48-4f2d-ad4b-3186c5f480cb":[1]},"AA-QAP-018":{"cs_2b0955aa-64ef-42f9-ac85-c9a401782e34":[1]},"AA-SMEM-008":{"cs_0a8c26e8-6e3c-4909-b3a9-bd33f41f3af0":[1,2]},"AA-SMEM-014":{"cs_22029fe6-5ac2-4a8d-b592-e28693838c8a":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82]},"AA-ACL-TEST-001":{"cs_aaaf26c4-50c8-407a-8c67-3249a93734c1":[1]},"AA-ACL-TEST-003":{"cs_d19a0baa-6237-424f-a3f1-74d7c8dcff19":[1,2]},"AA-AGENT-EVAL-011":{"cs_6dad7cac-dae0-4093-bf71-21c4e1a3aeea":[1]},"AA-AGG-TEST-001":{"cs_d187c478-6ee2-41de-8dee-0a87b3210889":[1]},"AA-AGG-TEST-002":{"cs_1d89b929-097c-48c6-9d0c-3bd4cd493c9e":[1]},"AA-AGG-TEST-003":{"cs_c9036712-f2d7-433e-a67f-4d53d63e9f6f":[1]},"AA-AGG-TEST-004":{"cs_a7b1d437-5007-48f1-81b7-3eb1cd376657":[1]},"AA-AGG-TEST-005":{"cs_66d20519-4757-48dd-9f59-b460b6ff88e3":[1]},"AA-AGG-TEST-006":{"cs_fb3c9dbe-8915-4271-9e3a-714c7da07d2d":[1]},"AA-AGG-TEST-007":{"cs_51fffb48-86a7-421a-a862-8d3fedd83771":[1]},"AA-AGG-TEST-008":{"cs_e5492b49-ca5f-4e4b-a65e-f62066e1d334":[1]},"AA-AGG-TEST-009":{"cs_f0fb8168-0064-4848-bb81-2fca9c8bcb2f":[1]},"AA-AGG-TEST-010":{"cs_e8d23b6b-8d21-46ae-9e96-2743f39d1c90":[1]},"AA-AGG-TEST-011":{"cs_dd7095cd-2d84-4d56-92fe-397ba0231127":[1]},"AA-AGG-TEST-012":{"cs_88b610d3-5943-4dbb-bdab-d907fb7fd178":[1]},"AA-AGG-TEST-013":{"cs_6bbcdc2c-e8cb-4661-93fd-3afbd6ac5eac":[1]},"AA-AGG-TEST-014":{"cs_de9416d9-1b7a-4002-bd00-41c19b870c97":[1]},"AA-AGG-TEST-015":{"cs_7b4bcd7d-9017-4fe2-8d31-34cc857d6379":[1]},"AA-AGG-TEST-016":{"cs_41bc3e57-2954-4ee7-85a4-0e8b83e65440":[1]},"AA-AGG-TEST-017":{"cs_20d278ea-71ee-4c0f-be0c-a55882723d3e":[1]},"AA-AGG-TEST-018":{"cs_53792c1a-3b73-49a2-9bc9-d1517d8b55a9":[1]},"AA-AGG-TEST-019":{"cs_88f66f7b-3554-4509-b435-0a87abf90b85":[1,2]},"AA-AGG-TEST-020":{"cs_527dd573-0c59-47a7-abfc-9283130bc5a9":[1,2,3]},"AA-AGG-TEST-021":{"cs_a257359d-53e3-4649-bbbc-479a1b41fe19":[1]},"AA-AGG-TEST-022":{"cs_c9ca2e27-9f0c-4548-8934-ea4db12826c7":[1]},"AA-AGG-TEST-023":{"cs_0a17a2b5-8c48-41f1-a3b9-b610a19a0fc6":[1]},"AA-AGG-TEST-024":{"cs_b3439381-1d55-415b-b082-a76aa3cad539":[1]},"AA-AIN-TEST-001":{"cs_bfadec4f-03c4-4d25-a9f5-b16f189c21b4":[1]},"AA-AIN-TEST-002":{"cs_26e2024d-a46d-4169-82b2-59f705a19c68":[1]},"AA-AIN-TEST-003":{"cs_2c4423d3-5b09-4da3-8d91-d4c5691cc2a9":[1]},"AA-AIN-TEST-004":{"cs_3a9de941-8b60-437d-8a7b-c198a85934b3":[1]},"AA-AIN-TEST-005":{"cs_bcae2ef2-b017-4895-9c6f-0a86f6a6acc0":[1]},"AA-AIN-TEST-007":{"cs_2950e02a-b9ff-4623-a761-5bda2c0ddbb9":[1]},"AA-AIN-TEST-009":{"cs_7c07a16b-603d-42cf-9dc7-83db82e206fd":[1]},"AA-AIN-TEST-010":{"cs_1b003250-a990-47ce-ac55-1b93389f7d3a":[1]},"AA-AIN-TEST-011":{"cs_4bf8f81e-0368-4472-9aa8-f55d1fd17e87":[1]},"AA-AIN-TEST-012":{"cs_c7abea4b-404d-4a39-bcfb-006d2625cffa":[1]},"AA-AIN-TEST-015":{"cs_d44e6097-b3c4-4a00-934b-54b3b73e51c1":[1]},"AA-AIN-TEST-016":{"cs_69369cfb-ddfa-4fbc-9985-f7388e9d4b13":[1]},"AA-AIN-TEST-017":{"cs_80a10f87-d057-4ba0-983e-87bd85206ba0":[1]},"AA-AIN-TEST-019":{"cs_c4e7b311-075a-49d4-884b-ac2ec5cdc07e":[1]},"AA-AIN-TEST-020":{"cs_52a4cb70-6c02-471d-9d72-97b0d58f1062":[1]},"AA-AIN-TEST-021":{"cs_fd7767c5-6fa5-4f5e-b513-719996b3d835":[1]},"AA-AIN-TEST-023":{"cs_1b525b7d-f048-4885-9356-a5db4003e262":[1]},"AA-AIN-TEST-024":{"cs_d3074099-a49b-48e2-9eb8-8a7150b2a05c":[1]},"AA-AIN-TEST-025":{"cs_f576086c-e4bd-4d4c-8ba3-a7982f13975c":[1]},"AA-AIN-TEST-026":{"cs_a52a9f0b-b34c-4058-846a-132f253dd282":[1]},"AA-AIN-TEST-027":{"cs_64ac9748-386c-4e36-9cc9-d03727c088d7":[1]},"AA-AIN-TEST-028":{"cs_5170eb86-dd13-4764-bfd9-b3d995fdd7a4":[1]},"AA-AIN-TEST-029":{"cs_98d0c806-fedf-44db-b1ca-2e73cb161bb3":[1]},"AA-AIN-TEST-030":{"cs_6bebed11-46f2-48d1-98f7-5221392baf59":[1]},"AA-AIN-TEST-031":{"cs_b507d135-2fce-4141-9cf4-99a8db524b32":[1]},"AA-AIN-TEST-032":{"cs_be3fb637-a0ad-40d6-958d-5849194a58d4":[1]},"AA-AIN-TEST-033":{"cs_2efea08a-2e49-4b1f-8c27-5701eaad2223":[1]},"AA-AIN-TEST-034":{"cs_517d5444-4fce-4218-b0ec-0f15417c6d44":[1]},"AA-AIS-TEST-001":{"cs_5093507f-df93-4811-8a75-b0f614bc7eaf":[1]},"AA-AIS-TEST-002":{"cs_48924fd5-1e41-4c87-957f-c4eb2ba36145":[1]},"AA-AIS-TEST-003":{"cs_bb625482-35c2-45b8-b2f0-4882e86d043d":[1]},"AA-AIS-TEST-004":{"cs_1e9921fc-1e16-4aca-ae11-b1fdaccbe661":[1]},"AA-AIS-TEST-005":{"cs_ee447dfb-03b9-4e2a-8cc8-cbf01d314e23":[1]},"AA-AIS-TEST-006":{"cs_f051cd52-0cc7-457c-a4e9-9509b9caf31c":[1]},"AA-ASG-TEST-001":{"cs_e814c128-c26e-4fbb-be15-1f43ada94ce1":[1]},"AA-ASG-TEST-002":{"cs_ca94ecf9-c976-47f4-a727-ebdceed1514d":[1]},"AA-ASG-TEST-003":{"cs_aab1aa0d-86e7-4e54-be29-ddd46101aab2":[1]},"AA-ASG-TEST-004":{"cs_6f4369e0-53b5-4fcf-86b8-0b505da07bdb":[1]},"AA-ASG-TEST-005":{"cs_ca212041-f8f2-4f9a-b2fb-99b52a7f04da":[1]},"AA-ASG-TEST-006":{"cs_fc3a65ff-e924-4822-975a-751329e2d989":[1]},"AA-ASG-TEST-007":{"cs_7e3db709-eaa0-40b5-8e57-99266b37dbb1":[1]},"AA-ASG-TEST-008":{"cs_82f5af33-fc98-49e3-b8de-7ad1a5aa42d0":[1]},"AA-ASG-TEST-009":{"cs_9baeae71-8e28-4123-9728-277b723723a5":[1]},"AA-ASG-TEST-010":{"cs_3040c05c-ae67-442f-aa55-82ac219a9828":[1]},"AA-ASG-TEST-011":{"cs_c1a78368-d926-4edd-b827-f23cf1e106be":[1]},"AA-ASG-TEST-012":{"cs_8b32a200-a3da-461e-ac48-bb60a888fe22":[1]},"AA-ASG-TEST-013":{"cs_161105d8-c229-4f71-aa40-9bf0cfba1428":[1]},"AA-ASG-TEST-014":{"cs_f9d38e5b-7457-4215-a431-15e8c6f3c726":[1]},"AA-ASG-TEST-015":{"cs_289c7b54-27b7-4cdb-b769-1ecd177acae8":[1]},"AA-ASG-TEST-016":{"cs_1f39f8c4-16cb-4fd7-a001-fe334fc9a1a2":[1]},"AA-ASG-TEST-017":{"cs_3d78b70f-9b26-4a60-8c51-c0110f131e83":[1]},"AA-ASG-TEST-018":{"cs_0592dc37-18b1-4c10-9afa-aefb225b08af":[1]},"AA-ASG-TEST-019":{"cs_f2e438f3-adf4-4fbe-b356-0856e398fc39":[1]},"AA-ASG-TEST-020":{"cs_dc74d2cd-d680-44a5-8966-1ee8aff14341":[1]},"AA-ASG-TEST-021":{"cs_39b67187-b369-49ad-bd28-579f4630de97":[1]},"AA-ASG-TEST-022":{"cs_1ba649b1-29d6-4ef5-9f78-5e2aa4bfe1be":[1]},"AA-ASG-TEST-023":{"cs_bcee14c3-2c9b-44a0-8462-ccee76b6b2d3":[1]},"AA-ASG-TEST-024":{"cs_a400ba52-6ea1-45e1-bf58-b072cdf114ea":[1]},"AA-ASG-TEST-025":{"cs_fa838cd1-de9b-46bd-ab29-79a3437267dc":[1]},"AA-ASG-TEST-026":{"cs_c22f160c-8eb5-419a-9638-153a2f9e74f5":[1]},"AA-ASG-TEST-027":{"cs_b7f76707-d5c9-4232-971b-2b02c696e109":[1]},"AA-ASG-TEST-028":{"cs_2043090f-f969-4176-9b48-2a2def11f75c":[1]},"AA-ASG-TEST-029":{"cs_297ab471-8438-4f59-8e7f-1e2d3d3dfad3":[1]},"AA-ASG-TEST-030":{"cs_0389a1ed-d055-4d00-bbe4-7e412468dbb7":[1]},"AA-ASG-TEST-031":{"cs_b6c473bf-b771-41c9-a916-88c5ae31e215":[1]},"AA-ASG-TEST-032":{"cs_3c790ac9-3e32-4186-8a9f-15097beacd4b":[1]},"AA-ASG-TEST-033":{"cs_f1e87b9d-67c8-4d9d-88fd-26a0641bc47a":[1]},"AA-ASG-TEST-034":{"cs_6c31b8de-3e9c-43cc-a782-128deaf72219":[1]},"AA-ASG-TEST-035":{"cs_ae90e508-5183-4253-a409-095cf75eec81":[1]},"AA-ASG-TEST-036":{"cs_a0a3b273-4404-41d2-84e1-d97a30c3871e":[1]},"AA-ASG-TEST-037":{"cs_bef37a68-f0e9-424c-bd4d-95b6aaa0938a":[1]},"AA-ASG-TEST-038":{"cs_0bddee79-2492-4d0b-80d0-beff154bfd0d":[1]},"AA-ASG-TEST-039":{"cs_5bd50402-9cd5-4a64-8090-a2b3482afd97":[1]},"AA-ASG-TEST-040":{"cs_e11fa5d1-c985-4d91-beae-167c4292492f":[1]},"AA-ASG-TEST-041":{"cs_305c0b9d-3962-46bd-b387-f29f0252e9f7":[1]},"AA-ASG-TEST-042":{"cs_af2aebe3-bba7-4cd8-9574-9648e0480fec":[1]},"AA-ASG-TEST-043":{"cs_c8e8d283-87e1-47bf-9273-247745e0c2f6":[1]},"AA-ASG-TEST-044":{"cs_0b5a5f9a-1f4b-4124-8214-8f6701b9bdd8":[1]},"AA-ASG-TEST-045":{"cs_b8ec2519-6da8-4578-8f08-03b383de8dcd":[1]},"AA-ASG-TEST-046":{"cs_d3957ba6-2eaa-4ed6-9258-00de1eed9921":[1]},"AA-ASG-TEST-047":{"cs_571ef388-4fd7-4b3f-94c3-1464a310c0f0":[1]},"AA-ASG-TEST-048":{"cs_353d67b2-c7ca-4cf6-a87d-1d11be48a4bd":[1]},"AA-ASG-TEST-049":{"cs_7ff0b6f5-3de5-4c14-a019-fda9f41dce7e":[1]},"AA-ASG-TEST-050":{"cs_6845ef6f-bc85-4280-9e2d-6e2bf4d2cc80":[1]},"AA-ASG-TEST-051":{"cs_17a13b66-5917-4b85-8ea8-99585b4ff16d":[1]},"AA-ASG-TEST-052":{"cs_996f0511-af3b-4ccb-ad05-dc96526a47a6":[1]},"AA-ASG-TEST-053":{"cs_3dca4143-b75a-4e38-9867-3229d98220ef":[1]},"AA-ASG-TEST-054":{"cs_a2b9c676-07d1-4dd9-a218-99f9d44a319a":[1]},"AA-ASG-TEST-055":{"cs_534036e8-5b1e-4c4e-9f97-49d298eb202c":[1]},"AA-ASG-TEST-056":{"cs_f956df5a-a016-4e19-84ca-fb47c15ff580":[1]},"AA-ASG-TEST-057":{"cs_24940321-221f-44e5-aa51-dea718476a0c":[1]},"AA-ASG-TEST-058":{"cs_ec223ef5-ab87-49de-931a-e38fd2758a2a":[1]},"AA-ASG-TEST-059":{"cs_7e882b30-9734-4e3a-b46b-0c5886467726":[1]},"AA-ASG-TEST-060":{"cs_6178dd15-48be-47b1-a3a1-e33fd495eaea":[1]},"AA-ASG-TEST-061":{"cs_6d16b372-4227-479b-b544-753a47f47e06":[1]},"AA-ASG-TEST-062":{"cs_bd07c85f-301b-404a-b71d-233411bb7545":[1]},"AA-ASG-TEST-063":{"cs_f9d520d6-33dc-46d4-a3a0-2b535394f375":[1]},"AA-ASG-TEST-064":{"cs_10677f05-8825-4822-9d35-75318da96a83":[1]},"AA-ASG-TEST-065":{"cs_eca17eb7-39a0-4f4a-aa37-1e470e81f6ff":[1]},"AA-ASG-TEST-066":{"cs_dd78dd0a-c191-44c9-8b3c-ee627693c730":[1]},"AA-ASG-TEST-067":{"cs_4f886002-136b-4b40-81fc-58479d218ad5":[1]},"AA-ASG-TEST-068":{"cs_3de14bf8-6029-402c-a743-38e8047debd6":[1]},"AA-ASG-TEST-069":{"cs_6f62b2fb-560d-4ba6-8d24-37c2f3603b37":[1]},"AA-ASG-TEST-070":{"cs_dff7172c-0e6e-4302-9a60-30966e2fc4c8":[1]},"AA-ASG-TEST-071":{"cs_08bc7ab0-a224-4bfd-a94d-b194ba970f99":[1]},"AA-ASG-TEST-072":{"cs_8a08bbfe-b607-409d-aec4-e2cea29ca25a":[1]},"AA-ASG-TEST-073":{"cs_31fd6055-b127-422f-9dd5-9e1ff27a2be6":[1]},"AA-ASG-TEST-074":{"cs_be11cf68-b0e3-493b-8751-59ec42763918":[1]},"AA-ASG-TEST-075":{"cs_17a7a2b4-a724-4275-9dfe-3cc826175fc1":[1]},"AA-ASG-TEST-076":{"cs_ac2a8288-a8ce-4c6d-83cc-02f832e06444":[1]},"AA-ASG-TEST-077":{"cs_0321cb3d-881e-4e9f-9e1f-29d8239e75f5":[1]},"AA-ASG-TEST-078":{"cs_c3986d0b-c611-45e1-bcdf-98ef3d3cacd5":[1]},"AA-ASG-TEST-079":{"cs_bc99572f-05d5-49e9-a58f-1f447c8f2f07":[1]},"AA-ASG-TEST-080":{"cs_579664bf-0e2e-4a2d-97f7-30a12a331e3d":[1]},"AA-ASG-TEST-081":{"cs_be273c83-35be-43f6-ba5a-c116a56bbd14":[1]},"AA-ASG-TEST-082":{"cs_ad1dea93-5f75-4a4d-88b5-f3a00673d131":[1]},"AA-ASG-TEST-083":{"cs_291fdc7a-7eff-48ee-8e4e-59f565298482":[1]},"AA-ASG-TEST-084":{"cs_db04c5d7-a14c-45b3-913f-e62bd33d6b7d":[1]},"AA-ASG-TEST-085":{"cs_46652de0-92e0-4cb2-8ad0-4d6aedcdb5d8":[1]},"AA-ASG-TEST-086":{"cs_fc71b53a-ab53-48ce-8722-bda30249619d":[1]},"AA-ASG-TEST-087":{"cs_4feefb45-50b0-4886-a9c4-9523af26dcca":[1]},"AA-ASG-TEST-088":{"cs_1b6cf939-35f0-48ae-b4fd-d5961e2e9a75":[1]},"AA-ASG-TEST-089":{"cs_bd076729-c6bb-4db4-a45b-396b7861000a":[1]},"AA-ASG-TEST-090":{"cs_87f8c440-97a9-4e69-b72a-9c82f2c875cf":[1]},"AA-ASG-TEST-091":{"cs_a0e28295-1de8-4b65-b3e6-3948fda5b248":[1]},"AA-ASG-TEST-092":{"cs_2030d078-bbee-4e8a-985f-313d69ff2346":[1]},"AA-ASG-TEST-093":{"cs_98fe601d-16f2-44b8-b12a-fbff423e923b":[1]},"AA-ASG-TEST-094":{"cs_8379376c-5cea-4c18-9d9b-176774e96efb":[1]},"AA-ASG-TEST-095":{"cs_8d52813f-5977-428d-a245-5d767002e05e":[1]},"AA-ASG-TEST-096":{"cs_17f5fdc6-f36b-490e-9dc4-f5ac8e8d2fa8":[1]},"AA-ASG-TEST-097":{"cs_01bfee00-98c3-4db3-8e6c-564862be3e27":[1]},"AA-ASG-TEST-098":{"cs_0b8f94f8-750b-40f3-ac77-56e23c2df45c":[1]},"AA-ASG-TEST-099":{"cs_c12c547a-4fd6-48d3-884b-85e052a97c8a":[1]},"AA-ASG-TEST-100":{"cs_cb687bb4-6cd8-45c2-8d09-fa733100a253":[1]},"AA-ASG-TEST-101":{"cs_d01ee5e1-2707-4f87-acd5-7d0ebab4db07":[1]},"AA-ASG-TEST-102":{"cs_4ff9fd20-38f2-48b7-b44c-5d0ea0cf3dd9":[1]},"AA-ASG-TEST-103":{"cs_dfcafe07-854c-49dc-abf5-2f3fd9841dee":[1]},"AA-ASG-TEST-104":{"cs_7616fb3e-1931-43bb-ae98-2077497edaa9":[1]},"AA-ASG-TEST-105":{"cs_464730e6-c246-4f39-b003-e713d72527e7":[1]},"AA-ASG-TEST-106":{"cs_cccad06c-becf-4897-a085-d32fb62f2172":[1]},"AA-ASG-TEST-107":{"cs_cb17576e-0091-4cb8-ac1e-b2ccb5ca529e":[1]},"AA-ASG-TEST-108":{"cs_2f67956b-52be-4b20-bf72-67f2b046e6ae":[1]},"AA-ASG-TEST-109":{"cs_645c7303-87b2-4c12-884e-ddf587b375b7":[1]},"AA-ASG-TEST-110":{"cs_78569b4d-238f-4643-957e-767722d119f3":[1]},"AA-ASG-TEST-111":{"cs_0756a574-9e47-44fa-a869-89ca64084749":[1]},"AA-ASG-TEST-112":{"cs_787cca75-3903-4b79-bcc4-349cfa153d17":[1]},"AA-ASG-TEST-113":{"cs_0e2a869e-6a1c-4d26-8025-5446e85eb05a":[1]},"AA-ASG-TEST-114":{"cs_d50875ea-b35d-4d52-afdb-4f821524fe28":[1,2]},"AA-ASG-TEST-115":{"cs_8064658a-246c-4aad-8de7-9f7f36887fc2":[1,2]},"AA-ASG-TEST-116":{"cs_fc7cb991-8c73-4ce1-9fc4-ae0f892a6cbe":[1,2]},"AA-ASG-TEST-117":{"cs_186c971a-0a10-4e45-8e11-eea2a9931d24":[1,2]},"AA-ASG-TEST-118":{"cs_cb8598b6-282d-43f3-9f03-f2812b236048":[1,2]},"AA-AUTO-TEST-001":{"cs_a3e5c419-9c4a-4554-bbc8-e80afc0b3756":[1,2]},"AA-AUTO-TEST-003":{"cs_0613c777-0cae-457b-aff3-7eed2c447b46":[1,2]},"AA-AUTO-TEST-004":{"cs_cb79bc9d-dd01-4b19-9a55-dcdc114a7fcc":[1,2,3]},"AA-AUTO-TEST-005":{"cs_18c8af2c-efcf-41d4-8bb8-ee23eafb2098":[1,2]},"AA-AUTO-TEST-006":{"cs_29bcea5e-a1ff-4496-8b37-955a6c312421":[1,2]},"AA-AUTO-TEST-007":{"cs_cf851ce6-1fea-4ab9-9654-0ae0eaa032d5":[1,2]},"AA-AUTO-TEST-008":{"cs_090d89b4-a4dd-432f-b8e3-11ae9c80f1c2":[1,2,3]},"AA-AUTO-TEST-010":{"cs_81a92ea9-a27d-4766-85dc-7d77dc5215cc":[1,2]},"AA-AUTO-TEST-011":{"cs_aad2550f-210b-4785-b6c2-58eb89faf16e":[1,2]},"AA-AUTO-TEST-012":{"cs_1c535a77-11d3-436e-855d-06e929f90008":[1,2]},"AA-AUTO-TEST-013":{"cs_42ea94f8-58d3-4607-a0a3-f4c9571fae79":[1,2]},"AA-CAL-TEST-001":{"cs_2a24cb44-74d5-464a-abde-c6a54eed1b73":[1,2]},"AA-CAL-TEST-002":{"cs_79f317a5-4a5a-4d78-8ad2-66ea9f234117":[1,2]},"AA-CAL-TEST-003":{"cs_1435f63d-7d3c-40b4-b122-77a7fb95c4b2":[1,2]},"AA-CAL-TEST-004":{"cs_a0163a46-6777-4a91-9523-6b3ca19711b3":[1,2]},"AA-CAL-TEST-006":{"cs_8bb4dea9-2284-4c86-82e4-5fcca9b50b08":[1,2]},"AA-CAL-TEST-009":{"cs_0dc9f124-2d59-4e2b-b5cb-3c0cf33d0038":[1,2]},"AA-CAL-TEST-010":{"cs_fcc7d084-153d-4c80-a053-3bfbafec019e":[1,2]},"AA-CAL-TEST-011":{"cs_4116dbc2-61ca-4e09-829b-80e8f534ff0f":[1,2]},"AA-CAL-TEST-012":{"cs_f11f7ab7-8f01-4086-9188-bef08ccb90d6":[1,2]},"AA-CAL-TEST-013":{"cs_b00d12e9-46d9-47ec-97e9-c90402f4e136":[1,2]},"AA-CAL-TEST-014":{"cs_e2d9a735-40d2-4d17-af31-6fc08b16c2c2":[1,2]},"AA-CAL-TEST-015":{"cs_375d5d77-8626-4377-b131-3a45ed86630b":[1,2]},"AA-CAL-TEST-016":{"cs_cdb9b319-c48f-4f57-8a99-5531fe5f97cc":[1,2]},"AA-CAL-TEST-019":{"cs_edea3533-894c-4e5b-8971-de087fc374a1":[1,2]},"AA-CAL-TEST-021":{"cs_b9963480-27c7-4e0f-aa7b-613044c1cfd7":[1,2]},"AA-CAL-TEST-022":{"cs_d49926e3-70e2-4ff6-bca7-2ff701d9f6e2":[1,2]},"AA-CAL-TEST-023":{"cs_0231c457-8ce6-43c8-9f52-62766e8d5fe6":[1,2]},"AA-CAL-TEST-024":{"cs_51e39a23-c388-492b-9369-fd6e379d682e":[1,2]},"AA-CAL-TEST-025":{"cs_fbb87009-bf44-48f4-9179-3c4cefd96909":[1,2]},"AA-CAL-TEST-026":{"cs_3ad8a2f8-e2a4-47e7-95a8-062cac7f7594":[1,2]},"AA-CAL-TEST-027":{"cs_a0451666-e7f0-4161-beef-28467afb74c1":[1]},"AA-CAL-TEST-028":{"cs_970ecbee-1a45-43cd-a1e3-04def9248287":[1,2]},"AA-CAL-TEST-029":{"cs_091d7f9c-e508-45c2-a351-507b0f6a2768":[1,2]},"AA-CAL-TEST-030":{"cs_a871c9df-094c-4c41-a808-3c4d97a2adad":[1,2]},"AA-CAL-TEST-031":{"cs_67bb4513-0cdb-4f46-ba83-9f6bd738cda3":[1,2]},"AA-CAL-TEST-032":{"cs_1df4ab83-b07c-4cb3-9683-0f9240a2d114":[1,2]},"AA-CAL-TEST-033":{"cs_e624ffe0-c96e-4bd1-9544-f18d4c013212":[1,2]},"AA-CAL-TEST-034":{"cs_00a2ad1f-4403-4946-9d01-496a9a18e372":[1,2]},"AA-CAL-TEST-035":{"cs_eb31c6b1-2244-448e-a28d-758607762078":[1,2]},"AA-CAL-TEST-037":{"cs_cf965aca-e419-4200-9bd5-c2786d1bbd7f":[1,2,3]},"AA-CAL-TEST-038":{"cs_dfdae96f-0d50-42b0-86d3-f66163b25bab":[1,2]},"AA-CAL-TEST-039":{"cs_05d36862-d3c2-4652-8589-0f4240b9e4f0":[1,2,3]},"AA-CAL-TEST-040":{"cs_382c6eeb-85e6-4a88-ab96-eb754f97d08b":[1,2,3]},"AA-CAL-TEST-041":{"cs_be75ca59-5913-4546-9def-174842fcb2ec":[1,2]},"AA-CAL-TEST-042":{"cs_174f1ac2-2b19-436e-8881-9054a6d4ce8b":[1,2]},"AA-CAL-TEST-043":{"cs_a4e0239f-e9f4-47cc-aa0d-6c304a8e31b4":[1,2]},"AA-CAL-TEST-044":{"cs_324fba1e-01b9-482a-b34c-bbdbcdd54553":[1,2]},"AA-CAL-TEST-045":{"cs_966cabf1-45d4-4e49-9a0e-6c0d57d1a44f":[1,2]},"AA-CAL-TEST-046":{"cs_54c0c94e-934a-44f1-9508-83eaf72d8263":[1,2]},"AA-CAL-TEST-047":{"cs_9cba3623-1133-4ded-95f1-789a6d3aed59":[1,2]},"AA-CAL-TEST-048":{"cs_7f75fb7a-f456-43ec-986e-2ac9e97cbd83":[1,2]},"AA-CAL-TEST-050":{"cs_81b97968-7755-4469-b1e0-77af5907ac10":[1,2]},"AA-CAL-TEST-051":{"cs_fd0c9718-ae22-43c9-aaf4-4ad6a2d46aa8":[1,2]},"AA-CAL-TEST-053":{"cs_eaae91a5-02af-4c71-a0c5-51358737c8a8":[1,2]},"AA-CAL-TEST-054":{"cs_1a01ac1c-d911-4076-b07f-b6d8cc1310cc":[1,2]},"AA-CAL-TEST-055":{"cs_e68a7ca9-1ce9-41ee-ab81-d9c03774232a":[1,2]},"AA-CAL-TEST-056":{"cs_ff64e586-6ade-45c6-ac42-3b686b4f4b84":[1,2]},"AA-CAL-TEST-057":{"cs_9b4912d1-079a-43d6-8019-2b86194059f7":[1,2]},"AA-CAL-TEST-058":{"cs_e88f52ae-42f5-4614-ac43-799257c3efa4":[1,2]},"AA-CAL-TEST-059":{"cs_df844538-1412-4c8f-bf85-ff14473dc61f":[1,2]},"AA-CAL-TEST-060":{"cs_77fd1f30-67c3-44c6-b1db-9f9b12ae2922":[1,2]},"AA-CAL-TEST-061":{"cs_3da453f0-655b-4904-b1a0-7b8a5a5bcba3":[1,2]},"AA-CAL-TEST-062":{"cs_f85605f8-f72d-4f2d-a36b-f4da938dd1bf":[1,2]},"AA-CAL-TEST-063":{"cs_f0251e77-01c0-446a-a3b8-bc077fbf58b6":[1,2]},"AA-CAL-TEST-064":{"cs_2c4831f4-08ef-4f78-8465-dacac90ec2cb":[1,2]},"AA-CAL-TEST-065":{"cs_c45842f2-5eff-4ede-9176-d75b0b844c77":[1,2]},"AA-CAL-TEST-066":{"cs_9dd468b3-daf3-4704-9ef3-ff2036da44e9":[1,2]},"AA-CAL-TEST-067":{"cs_82bf0762-3312-4194-86a2-75de16321b7e":[1,2]},"AA-CAL-TEST-068":{"cs_eee22a85-fc24-44c9-9f9e-ae99b43baba4":[1,2]},"AA-CAL-TEST-069":{"cs_2e5dc841-353e-4347-8eb5-bdd5012ea126":[1,2]},"AA-CAL-TEST-070":{"cs_856305c4-9b57-4931-9f25-84df812d3b04":[1,2,3]},"AA-CAL-TEST-071":{"cs_bb8d3363-87b2-4cdd-b8a8-732b5c3b7230":[1,2,3]},"AA-CAL-TEST-072":{"cs_3852153e-4bd6-4283-b682-d5ba8aa00ce1":[1,2,3]},"AA-CAL-TEST-073":{"cs_2a0a076b-95bd-4ef1-8172-f2eb0b557731":[1,2,3]},"AA-CAL-TEST-074":{"cs_e0258d8e-5111-4453-835d-1f6ea5e8b800":[1,2]},"AA-CAL-TEST-075":{"cs_6c3fe8dd-28d0-4390-aed2-11437674da6e":[1,2]},"AA-CAL-TEST-076":{"cs_fabcb9e4-94db-46c3-9528-097dc0e41c52":[1,2]},"AA-CAL-TEST-077":{"cs_f0408bfe-3181-4e72-8feb-63a417b676e4":[1,2]},"AA-CAL-TEST-078":{"cs_6e53700a-1a3a-4037-87c6-81eda35ee8c2":[1,2]},"AA-CAL-TEST-079":{"cs_4b153f95-9235-4a3e-b0d5-4b792a731c54":[1,2]},"AA-CFB-TEST-001":{"cs_1805662e-d418-45ab-9210-3b1759c462ae":[1]},"AA-CFX-TEST-007":{"cs_e8fa09be-98b8-4a72-9906-015180f9224a":[1]},"AA-DEL-TEST-001":{"cs_13bd788a-4591-4c17-b1cc-4d800f5ce4f3":[1,2]},"AA-DEL-TEST-004":{"cs_eed89995-f138-4978-8c50-44023e20f4bb":[1,2]},"AA-FU-001":{"cs_f464cc2b-07e0-463a-ae10-c4705c2bf12e":[1]},"AA-FU-002":{"cs_cf42215b-f007-49a6-ac60-3bb741abc48e":[1]},"AA-FU-003":{"cs_ca15c03c-1591-4054-ba5c-8671f919aa4d":[1]},"AA-FU-004":{"cs_e3a2dbfd-6154-4134-a019-9b24b6e0f18d":[1]},"AA-FU-005":{"cs_f62d3c60-faff-484e-b667-b09c6e776de3":[1]},"AA-FU-006":{"cs_b7237332-c25d-4c11-ba0a-71fafad1f464":[1]},"AA-FU-007":{"cs_975c5b37-8ab0-4161-9871-12251a4ba40e":[1]},"AA-FU-008":{"cs_5682f8e9-6bd2-4904-b679-77fd1ffdbc48":[1]},"AA-FU-009":{"cs_c7c9b8d8-e8d2-426d-91e1-37aab852873c":[1]},"AA-FU-010":{"cs_2fb4b61b-ea5c-478a-93ec-725afb927dfd":[1]},"AA-FU-011":{"cs_91b2d160-8488-464d-9dad-c4bd5e6fd1cd":[1]},"AA-FU-014":{"cs_201a59e6-dd22-4519-b426-4f003acef123":[1]},"AA-FU-015":{"cs_bd49609b-286d-4d42-a7b1-a5a19e5168b7":[1]},"AA-FU-016":{"cs_7ade03b5-ac7b-493b-a437-8a06ae47088f":[1]},"AA-FU-017":{"cs_06153a02-922b-4680-ba8d-661713dbf95f":[1]},"AA-FU-019":{"cs_1e5b9278-82b2-4684-bb1c-fee6f4e48a46":[1]},"AA-FU-030":{"cs_79a2fb95-3c52-4104-9326-3d05ce14f9bc":[1]},"AA-FU-034":{"cs_90b7302b-ff55-4d29-aa16-03ba9ae02139":[1]},"AA-FU-037":{"cs_47581caa-43c4-49ef-9dd6-c23b39491604":[1]},"AA-FU-039":{"cs_d8346a28-dde7-4791-81df-481a3ad969bf":[1]},"AA-FU-040":{"cs_fa1f5b01-b7f0-41eb-a5f4-536777092f50":[1]},"AA-FU-041":{"cs_f135f359-aabe-4e08-a3af-c9e0176e780e":[1]},"AA-FU-042":{"cs_b2188ea1-22b2-426d-b13c-9a9b503f6af7":[1]},"AA-FU-043":{"cs_594d960a-c905-44c9-99f8-25ab8e30d345":[1]},"AA-FU-044":{"cs_4f274ef8-c1b7-4ba6-a74a-c89c5db03a47":[1]},"AA-FU-045":{"cs_6d04e80e-72a0-4d76-9bdd-3d42c735f9d5":[1]},"AA-FU-047":{"cs_7c5456ac-66d0-4455-a407-8826b39399b2":[1]},"AA-FU-048":{"cs_dad40ef3-a7a6-4dfb-ae67-5a28c828ad7b":[1]},"AA-FU-049":{"cs_e1e8d193-04c6-4cda-bbc0-087816a190b7":[1]},"AA-FU-050":{"cs_fc6f4591-cfb0-44f5-8a8e-0c3ab3315226":[1]},"AA-FU-051":{"cs_525ce469-b98b-4291-806c-15587d5703f6":[1]},"AA-FU-056":{"cs_bb921291-880f-411d-95ac-14a91dcc7223":[1]},"AA-FU-057":{"cs_931bcb18-fb18-4ef2-9292-3fb3b66ed823":[1]},"AA-FU-058":{"cs_bf07c001-5fab-44ee-b1bd-b72e67c2f472":[1]},"AA-FU-060":{"cs_004ad340-b635-4f87-ae28-5fe693015edc":[1]},"AA-FU-061":{"cs_ac08a35d-6302-4235-8112-e5eb5ceafd28":[1]},"AA-FU-063":{"cs_b56b5548-4903-4af9-b7e0-90aa8eb2f6c0":[1]},"AA-FU-067":{"cs_1dec2fac-5a10-43e0-bce6-cbc1000b1246":[1]},"AA-FU-069":{"cs_eb45b29e-5a54-4fc3-9c67-d2067fd1f2a3":[1]},"AA-LANG-TEST-001":{"cs_b987186a-9295-48bb-825f-40abf03ec7c2":[1]},"AA-LANG-TEST-002":{"cs_e77ff87b-4d8e-49c3-8df1-8e0f868ef3e5":[1]},"AA-LANG-TEST-003":{"cs_20594291-f18d-4252-9535-a635865cfc06":[1]},"AA-LANG-TEST-004":{"cs_55cb3fb6-4e18-461b-aafb-c3aab7d23e5d":[1]},"AA-LANG-TEST-005":{"cs_0595fdab-daf6-49b2-af85-1ed0d4d818c7":[1,2]},"AA-MRD-TEST-001":{"cs_1f92bb93-420f-42c8-94d5-bf057d230a1c":[1]},"AA-MRD-TEST-002":{"cs_40c28f3b-84b4-4cb5-aab4-d7bee6650b81":[1]},"AA-MULTI-TEST-002":{"cs_d13fb18d-f950-4de4-81e2-7990907f7395":[1,2,3]},"AA-MULTI-TEST-003":{"cs_49a8a99c-4b12-4788-9efe-7fa484b3a504":[1]},"AA-MULTI-TEST-004":{"cs_a9184875-2138-42fc-9701-d9441f65abb2":[1]},"AA-MULTI-TEST-005":{"cs_ceef4294-0ad0-483c-ba74-7e92bec1b143":[1,2,3]},"AA-MULTI-TEST-006":{"cs_ec9b0efb-6e32-4c2c-8669-9a123661b4cc":[1]},"AA-MULTI-TEST-007":{"cs_0f07212e-a041-488a-98ed-04fe53cdfe9f":[1,2]},"AA-MULTI-TEST-008":{"cs_67caa0bd-f45b-4d69-9ba7-672cf86e9c91":[1]},"AA-MULTI-TEST-009":{"cs_ce544727-7052-455d-935c-b086d3ec41e8":[1]},"AA-MULTI-TEST-010":{"cs_01535c52-a392-4720-8c69-25faadfbe4a9":[1]},"AA-MULTI-TEST-011":{"cs_b774c439-48a8-4a49-887a-9468b0ec7b14":[1]},"AA-MULTI-TEST-012":{"cs_1f3e445f-a34b-4a2e-abf8-787cd1892a11":[1]},"AA-MULTI-TEST-013":{"cs_a59c5289-6fc2-4aff-8fb2-e070a8e71631":[1]},"AA-MWR-TEST-021":{"cs_6cd3a7cd-cb36-4544-8835-437b023dc889":[1]},"AA-PED-TEST-001":{"cs_9c81cb9c-61f3-4abb-96f5-6bfb996e5286":[1]},"AA-PED-TEST-002":{"cs_44ab8129-9290-480d-b96d-fba9240c8cea":[1]},"AA-PED-TEST-003":{"cs_b7948311-7bf7-4f1e-8475-dddbe46a8ea2":[1]},"AA-PED-TEST-004":{"cs_5dca6589-bba3-4b8e-a51c-c8c4dc1f40c1":[1]},"AA-PED-TEST-005":{"cs_1eda62aa-8935-4b8d-b34b-5b93f15c9f03":[1]},"AA-PED-TEST-006":{"cs_3ab35334-4e92-46fb-b317-3626f479621d":[1]},"AA-PED-TEST-007":{"cs_65a40599-3fd4-4887-bfbe-64f7b1a3a94c":[1]},"AA-PED-TEST-008":{"cs_f7babdcb-a158-4e62-b922-2e926b39e157":[1]},"AA-PROG-001":{"cs_8ba4458f-bd9e-4985-bbeb-e0ed9b28275a":[1]},"AA-PROG-002":{"cs_c704a4c2-e376-4aa4-bd30-c182b46a45f0":[1]},"AA-PROG-003":{"cs_e2612426-5b0d-43a1-9ad2-1e14353cb821":[1]},"AA-PROG-004":{"cs_57f61056-48df-49ad-abb2-053332585c29":[1]},"AA-PROG-005":{"cs_09661f67-10a2-49f1-ba8c-36488bff3c8a":[1]},"AA-PROG-006":{"cs_41fe87a5-81e4-4066-8789-239091454312":[1]},"AA-PROG-007":{"cs_081da6b5-bceb-4fbb-b719-37ab3f1dd990":[1]},"AA-PROG-008":{"cs_c4c72074-132b-47bf-a03f-53ee6cab8f5c":[1]},"AA-PROG-009":{"cs_c7c947c6-9733-47cc-9668-ea763ee2eaf0":[1]},"AA-PROG-010":{"cs_2a1cc1a7-99b0-41da-9a5c-662c62d9e992":[1]},"AA-PROG-011":{"cs_bb142fda-1582-4a9b-98a9-6e964552b2c4":[1]},"AA-PROG-012":{"cs_ec9597db-dce9-47e0-b10f-3c902667311e":[1,2]},"AA-QAP-001":{"cs_71db4e3a-96a4-4ac3-be14-0f7b929b9598":[1]},"AA-QAP-002":{"cs_56115982-f380-41a4-876b-d4f7922befe9":[1]},"AA-QAP-022":{"cs_495fa70c-a345-4d02-a4f5-0bf988488c0b":[1],"cs_897ffe6b-8013-42c4-b25b-814e4bba5f42":[2]},"AA-QAP-023":{"cs_79eba7d4-d30b-45d9-8f59-ccb7b3f3f771":[1]},"AA-QAP-024":{"cs_ae24f797-6a64-4018-bf56-6961cc7a2d02":[1]},"AA-QAP-027":{"cs_46700ea0-ea9e-48ea-a650-f6fa8e0c1cb4":[1]},"AA-QAP-028":{"cs_cba032b4-f703-4b4b-b7ea-f372df830f4b":[1]},"AA-RACE-TEST-001":{"cs_51f8ba30-3721-48a8-b4f1-c7cdfa61a6aa":[1,2]},"AA-RACE-TEST-004":{"cs_19e6bf9e-ab93-45a4-aa21-6dbfe65b1d33":[1,2]},"AA-RACE-TEST-005":{"cs_67586266-cea5-4faf-9325-834c7636995a":[1,2]},"AA-REAL-TEST-001":{"cs_95df60c8-8651-41df-b0a3-1e506251393d":[1]},"AA-REAL-TEST-002":{"cs_dc4e2677-535f-458f-b075-01c19030812f":[1,2]},"AA-REAL-TEST-003":{"cs_4ed4d0b1-216a-4fa5-8706-7faf23f489d7":[1,2]},"AA-REAL-TEST-004":{"cs_34f6b88b-2149-497d-8b1f-1fe51f516741":[1,2]},"AA-REAL-TEST-005":{"cs_9f01248b-3bc9-45ba-8423-1f9943100bf3":[1,2]},"AA-REAL-TEST-006":{"cs_b0d47c51-0f69-4cfc-9426-ed90fe195058":[1]},"AA-REAL-TEST-007":{"cs_8cff33be-4ee3-4e06-890a-2a6e34f1c9d5":[1]},"AA-REAL-TEST-008":{"cs_32e58d9c-ff8f-4441-9911-f4f1b865eba5":[1,2]},"AA-REAL-TEST-009":{"cs_01d51a5c-4fb3-41ea-9a09-f042f18f5a76":[1]},"AA-REAL-TEST-010":{"cs_83d55c3c-e3b6-4567-b6b2-14c5f18dd091":[1]},"AA-REAL-TEST-011":{"cs_ab8b2ca5-b899-4370-b9a5-fe22d9690a70":[1]},"AA-REAL-TEST-012":{"cs_bac7c872-6bc7-4d5c-aea4-3969843c3a7d":[1,2]},"AA-REAL-TEST-013":{"cs_5ed388bd-e3f6-43a2-9570-80281550a71e":[1,2]},"AA-REAL-TEST-014":{"cs_a98f01ce-c4d5-439a-b5e6-73e2de36d0ea":[1,2]},"AA-REAL-TEST-015":{"cs_d50eff94-3310-4c94-9dcb-1aa12564a75c":[1,2]},"AA-REAL-TEST-016":{"cs_ba18b42e-0f64-4b26-bf8d-b0e454abdc9e":[1,2]},"AA-REAL-TEST-017":{"cs_a0fc7b62-13ae-4999-a0de-e771ce9ac051":[1,2]},"AA-REAL-TEST-018":{"cs_66381471-c4a0-42c1-956b-3516389fc25b":[1,2,3]},"AA-REAL-TEST-019":{"cs_6da0564f-38a2-43f0-b43f-68e7086979bc":[1,2]},"AA-REAL-TEST-020":{"cs_e0946123-b999-4904-a85c-15e7249c3543":[1]},"AA-REG-SMEM-TEST-001":{"cs_b4d01424-6078-47b5-a7be-84f593831db8":[1,2,3]},"AA-SMEM-002":{"cs_cf63976c-756f-4e83-8a76-e41c0f0d298d":[1,2]},"AA-SMEM-003":{"cs_e03a7d0d-5531-40a5-b94c-bd7ccdfc397e":[1,2]},"AA-SMEM-004":{"cs_0311e4ee-99f7-446c-a06e-95796d173125":[1,2]},"AA-SMEM-005":{"cs_c89e5d8f-01ba-499e-aa90-264a305ca978":[1,2]},"AA-SMEM-006":{"cs_57245bdc-2d18-4b15-a9ec-6d469ac04516":[1,2,3]},"AA-SMEM-007":{"cs_9150d7a5-168a-4274-b023-9b3f2a30cd72":[1,2,3]},"AA-SMEM-009":{"cs_a6fe28bc-3db1-494b-9f56-03c65d0b0b61":[1,2,3]},"AA-SMEM-011":{"cs_3f922740-fa15-41bc-8178-c6ad9d6bed9c":[1,2,3]},"AA-SMEM-012":{"cs_c52172de-a34d-4b64-90e5-a1cf3556dcac":[1],"cs_0243f526-e614-4d95-a93e-5ebb74f468ff":[2]},"AA-SMEM-013":{"cs_3284b5bb-f4dc-4547-a9f2-4631afb242ba":[1],"cs_01bcafd0-2d08-4d14-94a2-b11ffa201c85":[2]},"AA-SMEM-015":{"cs_af66d3fa-c382-45c1-9e06-8e6377b4b55a":[1,3],"cs_2ee0e342-77ea-480d-ab72-c8e51cb068df":[2]},"AA-SMEM-016":{"cs_8d8c165d-0853-48a3-82c1-042470a858e0":[1],"cs_5dad7b7d-96ac-477b-92df-95c8d34326ba":[2]},"AA-SMEM-017":{"cs_c4d938f3-a199-4a15-a048-03c935bbbf29":[1,2,3,4,5]},"AA-SMEM-018":{"cs_4d30b8fa-bd0a-4704-9d36-871f9aa28c0f":[1,2]},"AA-SMEM-019":{"cs_f30d3328-e200-4255-8464-d95c66c20eb8":[1,2]},"AA-SMEM-020":{"cs_6daebc7f-e293-41bd-b4fb-483a1eb59e78":[1,2,3]},"AA-SMEM-021":{"cs_8d99711f-f7fa-4381-af7c-9b3b36adc8e7":[1,2,3]},"AA-SMEM-022":{"cs_e8e2ffa4-0857-4a95-b3c4-6bae53e1d1c7":[1,2]},"AA-UFB-TEST-025":{"cs_7c6a02ce-10ea-474e-aab1-2134b9573846":[1,2]},"AA-UFB-TEST-030":{"cs_801e90a4-6b1a-444d-a534-62b3b79c5e8b":[1,2]},"AA-UFB-TEST-031":{"cs_4173a529-cfcd-414e-87fd-bba66bba1491":[1,2]},"AA-UPB-TEST-001":{"cs_8b4db776-d41a-4947-ae34-8b46c4104127":[1]},"AA-UPC-TEST-001":{"cs_9057311d-fb8e-4a55-9917-0dcd72aac70a":[1,2]},"AA-UPL-TEST-001":{"cs_b2231078-5f72-4e66-aa1b-e9a0744087b9":[1,2,3]},"AA-UPS-TEST-026":{"cs_ae5d2d31-809f-4c5b-abc5-f227ddd34be4":[1,2]},"AA-WR-TEST-001":{"cs_3f024ad5-793f-4de1-a63f-297e7a550800":[1,2]},"AA-WR-TEST-002":{"cs_ab93957e-1a4a-44ed-aec9-96998e6dbbd7":[1,2]},"AA-WR-TEST-003":{"cs_2122d294-54ff-43f8-b641-bcd59eb1a214":[1,2]},"AA-WR-TEST-004":{"cs_171687e7-61cd-478b-9c05-d055ad54b1f1":[1,2]},"AA-WR-TEST-005":{"cs_e65e875c-5ed1-4c6b-957b-84cea1ee32e2":[1,2]},"AA-WR-TEST-006":{"cs_0694b265-5ebd-42bb-8bd7-74c28d4d9e98":[1,2]},"AA-WR-TEST-007":{"cs_3190fb50-7dda-4aed-b815-814ff4d2bc70":[1,2]},"AA-WR-TEST-008":{"cs_824c4bc2-c844-4602-a873-3e0a95589708":[1,2]},"AA-WR-TEST-011":{"cs_f5559503-a8cd-45ca-8a74-bbe5def3f49d":[1]},"AA-WR-TEST-012":{"cs_76e05c04-9db3-49a3-9123-7175a615f07a":[1]}};
  function executionInfo(row){
    if(!row.turns.length)return '';
    const groups=base.identity.source_digest==='18381fff65429496a05fbf6f323d1c74a9b751e310d80759cca44e5830e6ce4d'?Object.entries(caseSessions[row.case_id]||{}):[];
    const lines=groups.map(([id,nums])=>{
      const ranges=[];
      for(const n of nums){const last=ranges.at(-1);if(last&&last[1]+1===n)last[1]=n;else ranges.push([n,n]);}
      const rounds=ranges.map(([a,b])=>a===b?a:`${a}–${b}`).join('、');
      return `<div><span>第 ${rounds} 轮</span><code>${esc(id)}</code></div>`;
    });
    return `<div class="qa-sessions"><b>执行信息 · Session ID</b>${lines.join('')||'未采集'}</div>`;
  }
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
      executionInfo(row)+(row.override?`<div class="note">${esc(row.reason)} · ${esc(state.history.findLast(x=>x.case_id===row.case_id)?.actor_name)} · ${esc(time(row.updated_at))}</div>`:'')+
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
