/* Shared Allure-style result browser. Adapters own evidence and review authority. */
(() => {
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // One mutually exclusive, effective status per case. Saved human review wins.
  const statusLabels={fail:'失败',broken:'执行异常',pending_fix:'待修复',pass:'通过',blocked:'阻塞',not_executed:'待执行',unverified:'未验证',paused:'暂停',skip:'待复核',pending_qa:'待 QA 复核',deferred:'延期',timeout:'超时',local_fixture_pass:'本地回放',skipped:'跳过',unknown:'未知'};
  const statusKey=r=>{
    const value=r.current_status||r.status;
    if(r.reviewed||r.override)return value;
    if(['pending_fix','pending_qa','deferred'].includes(value))return value;
    if(r.execution_control?.state==='paused')return 'paused';
    if(r.report_pending_platform||r.execution_state==='not_executed'||r.kind==='not_executed')return 'not_executed';
    if(r.kind==='local_fixture_pass')return 'local_fixture_pass';
    if(r.kind==='timeout')return 'timeout';
    if(r.original_status==='broken')return 'broken';
    if(value==='pass'||value==='fail')return value;
    const raw={'通过':'pass','失败':'fail','阻塞':'blocked','待执行':'not_executed','未执行':'not_executed','未验证':'unverified','暂停':'paused','延期':'deferred','跳过':'skipped'}[r.raw_status];
    return raw||r.raw_status|| (r.original_status==='unknown'?'unknown':value==='skip'&&r.original_status==='skipped'?'skipped':value||'unknown');
  };
  const statusLabel=key=>Object.hasOwn(statusLabels,key)?statusLabels[key]:String(key);
  const statusCounts=rows=>{const c=Object.create(null);for(const row of rows){const k=statusKey(row);c[k]=(c[k]||0)+1;}return c;};
  const statusEntries=rows=>{const c=statusCounts(rows);return [...new Set([...Object.keys(statusLabels),...Object.keys(c)])].filter(k=>c[k]).map(k=>[k,statusLabel(k),c[k]]);};
  const group=r=>{const key=statusKey(r);return key==='pass'?'pass':['fail','pending_fix','broken'].includes(key)?'fail':['not_executed','local_fixture_pass','deferred','paused'].includes(key)?'unexecuted':'pending';};
  const labels={pass:'通过',fail:'失败',pending:'待复核',unexecuted:'未执行 / 延期'};
  const status=r=>statusLabel(statusKey(r));
  const counts=rows=>{const c={total:rows.length,pass:0,fail:0,pending:0,unexecuted:0};for(const r of rows)c[group(r)]++;return c;};
  const duration=n=>n==null||!Number.isFinite(Number(n))?'未采集':Number(n)<1000?Number(n)+'ms':(Number(n)/1000).toFixed(1)+'s';
  const time=v=>{if(!v)return'未记录';const d=new Date(v);return Number.isFinite(+d)?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(d):String(v);};
  const sessionIds=row=>{
    const turns=Array.isArray(row.turns)?row.turns.filter(t=>!t.op||['ask','continue'].includes(t.op)):[];
    const current=turns.map(t=>t.session_id||t.sessionId).filter(v=>typeof v==='string'&&v.trim());
    const saved=Array.isArray(row.session_ids)?row.session_ids:[row.session_id||row.sessionId];
    return [...new Set((current.length?current:saved).filter(v=>typeof v==='string'&&v.trim()).map(v=>v.trim()))];
  };
  const fields=pairs=>`<dl class="rb-fields">${pairs.map(([key,value])=>{
    const session=key==='Session ID',values=Array.isArray(value)?value:[value??'未记录'];
    return `<div${session?' class="rb-session-field" data-execution-sessions':['引用项目','引用任务'].includes(key)?' class="rb-reference-field" data-reference-objects':''}><dt>${esc(key)}</dt><dd>${(values.length?values:session?['未采集']:[]).map(x=>`<span class="rb-label${session?' rb-session-id':''}">${esc(x)}</span>`).join('')}</dd></div>`;
  }).join('')}</dl>`;
  const executionFields=(row,pairs)=>fields([...pairs,['Session ID',sessionIds(row)]]);
  const referenceSources=new Map();let activeReferenceReport='';
  function referencePairs(row){
    const inline=row.request_references,sidecar=referenceSources.get(row.report?.id||activeReferenceReport)?.cases?.[row.case_id];
    const sessions=sessionIds(row),at=row.executed_at||row.execution_latest_question_at||null;
    const bound=s=>s&&(!s.session_ids||JSON.stringify([...s.session_ids].sort())===JSON.stringify([...sessions].sort()))&&(!s.executed_at||Date.parse(s.executed_at)===Date.parse(at));
    const source=bound(sidecar)?sidecar:inline;
    if(!source)return [['引用对象',row.kind==='not_executed'?'尚未执行':'未采集']];
    if(source.session_ids&&JSON.stringify([...source.session_ids].sort())!==JSON.stringify([...sessions].sort())||source.executed_at&&Date.parse(source.executed_at)!==Date.parse(at))return [['引用对象','未采集']];
    const pairs=[['task','引用任务'],['project','引用项目'],['group','引用群聊/会话 ID'],['report','引用汇报 ID']].map(([kind,label])=>[label,[...new Map((source.objects||[]).filter(o=>o.kind===kind).map(o=>[o.id,['task','project'].includes(kind)?`${o.name||'名称未采集'}\nID：${o.id}`:o.id])).values()]]).filter(([,ids])=>ids.length);
    if(source.state==='partial')pairs.push(['引用证据','部分轮次未采集']);
    if(!pairs.length)pairs.push(['引用对象',source.state==='collected'?'未引用':source.state==='not_executed'?'尚未执行':'未采集']);
    return pairs;
  }
  async function loadReferences(url,identity,onReady){
    activeReferenceReport=identity.report_id;
    if(referenceSources.has(identity.report_id))return;
    referenceSources.set(identity.report_id,null);
    try{const r=await fetch(url,{cache:'no-store',credentials:'omit'});if(!r.ok)return;const value=await r.json();if(value.schema!=='agent_report.reference_sidecar.v1'||Object.keys(identity).some(k=>value.identity?.[k]!==identity[k])||!value.cases)return;referenceSources.set(identity.report_id,value);onReady?.();}catch(_){/* Missing historical request evidence remains uncollected. */}
  }
  class CaseIdFilter {
    constructor(root,onChange=()=>{}){
      this.root=root;this.onChange=onChange;this.selected=new Set();this.rows=[];
      root.classList.add('case-id-filter','case-number-filter');
      root.innerHTML='<summary aria-label="筛选用例编号（可多选）"><span data-case-number-label>用例编号：全部</span></summary><div class="case-id-filter-panel"><input type="search" data-case-number-search aria-label="搜索用例编号" placeholder="搜索用例编号，可用逗号分隔" autocomplete="off"><div class="case-id-filter-actions"><button type="button" data-case-number-all>全选搜索结果</button><button type="button" data-case-number-clear>清空已选</button></div><small data-case-number-count role="status" aria-live="polite"></small><div data-case-number-options role="group" aria-label="用例编号（可多选）"></div></div>';
      this.search=root.querySelector('[data-case-number-search]');this.list=root.querySelector('[data-case-number-options]');
      this.search.oninput=()=>this.render();
      this.list.onchange=e=>{const box=e.target.closest('[data-case-number-option]');if(!box)return;if(box.checked)this.selected.add(box.value);else this.selected.delete(box.value);this.apply();};
      root.querySelector('[data-case-number-all]').onclick=()=>{for(const row of this.matches())this.selected.add(row.case_id);this.apply();};
      root.querySelector('[data-case-number-clear]').onclick=()=>{this.selected.clear();this.apply();};
      root.addEventListener('toggle',()=>{if(root.open)this.search.focus({preventScroll:true});});
      root.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();root.open=false;root.querySelector('summary').focus({preventScroll:true});}});
      document.addEventListener('click',e=>{if(root.open&&!e.composedPath().includes(root))root.open=false;});
    }
    setRows(rows){this.rows=[...new Map(rows.map(row=>[row.case_id,row])).values()].sort((a,b)=>a.case_id.localeCompare(b.case_id,'en',{numeric:true}));this.render();}
    setSelected(ids){this.selected=new Set(ids);this.render();}
    matches(){const terms=this.search.value.trim().toLowerCase().split(/[\s,，;；]+/).filter(Boolean);return this.rows.filter(row=>!terms.length||terms.some(term=>row.case_id.toLowerCase().includes(term)));}
    apply(){this.render();this.onChange([...this.selected]);}
    reset(){this.search.value='';this.selected.clear();this.root.open=false;this.render();}
    render(){
      const rows=this.matches();const markup=rows.map(row=>`<label class="case-id-option"><input type="checkbox" data-case-number-option value="${esc(row.case_id)}"><span><b>${esc(row.case_id)}</b><small>${esc(row.scenario||row.title||'')}</small></span></label>`).join('')||'<p class="rb-note">没有匹配的用例编号</p>';
      if(this.markup!==markup){this.list.innerHTML=markup;this.markup=markup;}
      for(const box of this.list.querySelectorAll('[data-case-number-option]'))box.checked=this.selected.has(box.value);
      this.root.querySelector('[data-case-number-label]').textContent=this.selected.size?'用例编号：已选 '+this.selected.size+' 项':'用例编号：全部';
      this.root.querySelector('[data-case-number-count]').textContent=`匹配 ${rows.length} / ${this.rows.length} 项 · 已选 ${this.selected.size} 项`;
      this.root.querySelector('[data-case-number-clear]').disabled=!this.selected.size;
      this.root.querySelector('[data-case-number-all]').disabled=!rows.length||rows.every(row=>this.selected.has(row.case_id));
    }
  }
  class ResultBrowser {
    constructor(options){
      this.options=options;this.root=options.root;this.root.classList.add('rb-root');this.rows=[];this.all=[];this.visible=[];this.selected='';this.tab='overview';this.status='';this.sort='id';this.open=new Set();this.closed=new Set();this.revision=0;this.markup=new Map();
      this.root.innerHTML=`<section class="rb-left" aria-label="用例分组与筛选"><div class="rb-summary"></div><div class="rb-controls"></div><div class="rb-list-toolbar"><div class="rb-statuses" aria-label="结果快捷筛选"></div><label class="rb-sort">排序 <select aria-label="用例排序"><option value="id">默认顺序</option><option value="duration">耗时最长</option><option value="time">执行时间最新</option></select></label></div><div class="rb-tree" aria-label="分组用例"></div><div class="rb-list-caption" role="status"></div></section><section class="rb-right" aria-label="用例详情"><div class="rb-empty">请选择左侧用例查看详情</div><article class="rb-detail" hidden><header class="rb-detail-header"><div class="rb-detail-path"></div><div class="rb-stepper"><button type="button" data-rb-step="-1" aria-label="上一个用例">⌃</button><span class="rb-position"></span><button type="button" data-rb-step="1" aria-label="下一个用例">⌄</button><button type="button" data-rb-close aria-label="关闭用例详情">×</button></div><h2 class="rb-detail-title"></h2><div class="rb-detail-meta"></div></header><div class="rb-tabs" role="tablist" aria-label="用例详情页签">${[['overview','概览'],['history','历史'],['retries','重试'],['attachments','附件'],['environments','环境']].map(([id,label])=>`<button type="button" role="tab" data-rb-tab="${id}" aria-selected="${id==='overview'}">${label}</button>`).join('')}</div><div class="rb-tab-content" role="tabpanel"></div></article></section>`;
      if(options.controls)this.setControls(options.controls);
      this.root.addEventListener('click',e=>{
        const toggle=e.target.closest('[data-rb-group]');if(toggle){const key=toggle.dataset.rbGroup;if(this.isOpen(key,Number(toggle.dataset.depth))){this.open.delete(key);this.closed.add(key);}else{this.closed.delete(key);this.open.add(key);}this.renderTree();return;}
        const leaf=e.target.closest('[data-rb-case]');if(leaf){this.select(leaf.dataset.rbCase);return;}
        const tab=e.target.closest('[data-rb-tab]');if(tab){this.tab=tab.dataset.rbTab;this.showDetail(true);return;}
        const s=e.target.closest('[data-rb-status]');if(s){this.status=s.dataset.rbStatus;this.renderList();return;}
        const step=e.target.closest('[data-rb-step]');if(step){const i=this.visible.findIndex(r=>r.case_id===this.selected);const row=this.visible[i+Number(step.dataset.rbStep)];if(row)this.select(row.case_id);return;}
        if(e.target.closest('[data-rb-close]'))this.select('');
      });
      this.root.querySelector('.rb-sort select').onchange=e=>{this.sort=e.target.value;this.renderList();};
      this.root.querySelector('.rb-tree').addEventListener('keydown',e=>{
        const leaf=e.target.closest('[data-rb-case]');if(!leaf||!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft'].includes(e.key))return;
        e.preventDefault();if(e.key==='ArrowLeft'){this.root.classList.remove('rb-mobile-detail');return;}
        if(e.key==='ArrowRight'){this.select(leaf.dataset.rbCase);return;}
        const i=this.visible.findIndex(r=>r.case_id===leaf.dataset.rbCase),r=this.visible[i+(e.key==='ArrowDown'?1:-1)];if(r){this.expandFor(r);this.select(r.case_id);this.root.querySelector(`[data-rb-case="${CSS.escape(r.case_id)}"]`)?.focus();}
      });
    }
    setControls(node){this.root.querySelector('.rb-controls').appendChild(node);}
    setMarkup(selector,markup){if(this.markup.get(selector)!==markup){this.root.querySelector(selector).innerHTML=markup;this.markup.set(selector,markup);}}
    update(rows,all=rows){window.AgentBusinessView?.registerRows(all);this.rows=rows;this.all=all;this.revision++;this.renderList();}
    path(row){const path=(this.options.groupBy?.(row)||[row.module||'用例']).filter(Boolean).map(value=>window.AgentBusinessView?.readable(value)||value).filter(value=>/[\u3400-\u9fff]/.test(value));return path.length?path:['业务用例'];}
    isOpen(key,depth){return this.open.has(key)||!this.closed.has(key)&&(depth===0||this.rows.length<12);}
    expandFor(row){const p=this.path(row);for(let i=0;i<p.length;i++){const key=JSON.stringify(p.slice(0,i+1));this.closed.delete(key);this.open.add(key);}}
    select(id,notify=true){
      if(id&&!this.rows.some(r=>r.case_id===id))return;
      this.options.release?.();this.selected=id;this.tab='overview';if(id){this.expandFor(this.rows.find(r=>r.case_id===id));this.root.classList.add('rb-mobile-detail');}else this.root.classList.remove('rb-mobile-detail');
      this.renderTree();this.showDetail(true);if(notify)this.options.onSelect?.(id);
    }
    renderList(){
      const scoped=counts(this.all),matched=counts(this.rows);
      const flaky=this.all.some(r=>r.stability?.unstable===true)?this.all.filter(r=>r.stability?.unstable===true).length:'—';
      this.setMarkup('.rb-summary',`<span class="rb-total">总计<b>${scoped.total}</b></span><span title="仅展示已有执行证据标记，不把复评计为波动">不稳定<b>${flaky}</b></span><span title="没有完整的重试绑定时不推定重试数量">重试<b>—</b></span>${statusEntries(this.all).map(([k,label,n])=>`<span class="rb-metric ${k}">${esc(label)}<b>${n}</b></span>`).join('')}`);
      this.setMarkup('.rb-statuses',[['','全部',matched.total],...statusEntries(this.rows),...(this.status&&!statusCounts(this.rows)[this.status]?[[this.status,statusLabel(this.status),0]]:[])].map(([k,label,n])=>`<button type="button" data-rb-status="${esc(k)}" aria-pressed="${this.status===k}">${esc(label)}<span class="${esc(k)}">${n}</span></button>`).join(''));
      this.visible=this.rows.filter(r=>!this.status||statusKey(r)===this.status).slice().sort((a,b)=>this.sort==='duration'?(b.latency_ms??-1)-(a.latency_ms??-1)||a.case_id.localeCompare(b.case_id):this.sort==='time'?(Date.parse(b.executed_at||b.execution_latest_question_at)||0)-(Date.parse(a.executed_at||a.execution_latest_question_at)||0)||a.case_id.localeCompare(b.case_id):a.case_id.localeCompare(b.case_id,'en',{numeric:true}));
      if(this.selected&&!this.visible.some(r=>r.case_id===this.selected)){this.options.release?.();this.selected='';this.root.classList.remove('rb-mobile-detail');}
      this.renderTree();this.root.querySelector('.rb-list-caption').textContent=`显示 ${this.visible.length} / ${scoped.total} 条用例`;
      this.showDetail(false);
    }
    bars(rows){const c=counts(rows);return`<span class="rb-bars" aria-label="通过${c.pass}，失败${c.fail}，待复核${c.pending}，未执行${c.unexecuted}">${['fail','pass','pending','unexecuted'].filter(k=>c[k]).map(k=>`<span class="${k}" style="flex-grow:${c[k]}">${c[k]}</span>`).join('')}</span>`;}
    renderTree(){
      const tree=new Map();
      for(const row of this.visible){let map=tree;const path=this.path(row);for(let i=0;i<path.length;i++){if(!map.has(path[i]))map.set(path[i],{label:path[i],key:JSON.stringify(path.slice(0,i+1)),children:new Map(),rows:[]});const node=map.get(path[i]);node.rows.push(row);map=node.children;}}
      const branch=(map,depth)=>[...map.values()].map(node=>{const open=this.isOpen(node.key,depth);return`<div class="rb-branch"><button type="button" class="rb-group" data-rb-group="${esc(node.key)}" data-depth="${depth}" aria-expanded="${open}" style="--depth:${depth}"><span class="rb-chevron">${open?'⌄':'›'}</span><strong>${esc(node.label)}</strong>${this.bars(node.rows)}</button><div ${open?'':'hidden'}>${node.children.size?branch(node.children,depth+1):node.rows.map(r=>`<button type="button" class="rb-case ${group(r)}" data-rb-case="${esc(r.case_id)}" aria-current="${r.case_id===this.selected}" style="--depth:${depth+1}"><span class="rb-status-dot"></span><span class="rb-case-text"><small class="rb-case-id">${esc(r.case_id)}</small><strong>${esc(r.scenario||r.title)}</strong></span><time>${duration(r.latency_ms)}</time></button>`).join('')}</div></div>`;}).join('');
      const markup=branch(tree,0)||'<p class="rb-note">没有匹配的用例</p>';
      // A filter blur or cloud refresh can render again between pointerdown and
      // pointerup. Keep unchanged nodes so a real click and keyboard focus survive.
      if(markup!==this.treeMarkup){this.root.querySelector('.rb-tree').innerHTML=markup;this.treeMarkup=markup;}
    }
    showDetail(force){
      const row=this.rows.find(r=>r.case_id===this.selected),right=this.root.querySelector('.rb-right'),article=this.root.querySelector('.rb-detail');
      this.root.querySelector('.rb-empty').hidden=!!row;article.hidden=!row;
      if(!row){this.options.release?.();this.renderKey='';return;}
      this.root.querySelector('.rb-detail-path').textContent=this.path(row).join(' / ');
      this.root.querySelector('.rb-detail-title').textContent=row.scenario||row.title;
      this.setMarkup('.rb-detail-meta',`${this.options.statusControl?.(row)||`<span class="rb-status ${group(row)}">${esc(status(row))}</span>`}<span class="rb-case-number" data-case-number title="用例编号">${esc(row.case_id)}</span><span>${esc(row.priority||'优先级未记录')}</span><span title="本次用例完整执行耗时">${duration(row.latency_ms)}</span>${this.options.action?.(row)||''}`);
      const index=this.visible.findIndex(r=>r.case_id===row.case_id);this.root.querySelector('.rb-position').textContent=`${index+1}/${this.visible.length}`;
      for(const b of this.root.querySelectorAll('[data-rb-step]'))b.disabled=!this.visible[index+Number(b.dataset.rbStep)];
      for(const b of this.root.querySelectorAll('[data-rb-tab]'))b.setAttribute('aria-selected',String(b.dataset.rbTab===this.tab));
      const key=row.case_id+':'+this.tab;
      const slot=this.root.querySelector('.rb-tab-content');
      if(force||this.renderKey!==key){this.options.release?.();slot.replaceChildren();this.options.detail(row,this.tab,slot);this.renderKey=key;right.scrollTop=0;}
      else this.options.refreshDetail?.(row,this.tab,slot);
    }
    release(){this.options.release?.();}
  }
  function verdict(row){
    const original=String(row?.reason||''),plain=row?.plain_language;
    const review=row?.review_reuse;
    const manual=row?.override||row?.inherited_override||row?.reviewed||review&&!review.source_reset&&!review.source_workflow_released&&!review.source_deferral_released&&(review.mode==='live_source'||review.mode==='saved_remote_manual_priority'||review.actor||review.actor_name);
    return !manual&&plain?.source_reason===original&&(!plain.source_status||plain.source_status===row.status)&&typeof plain.text==='string'&&plain.text.trim()?plain.text:original;
  }
  window.AgentTestBrowser={ResultBrowser,CaseIdFilter,referencePairs,loadReferences,esc,group,status,counts,duration,time,fields,sessionIds,executionFields,statusKey,statusLabel,statusCounts,statusEntries,verdict};
})();
