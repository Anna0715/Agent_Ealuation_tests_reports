/* Case definitions have no fabricated execution/review identity. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const q=new URLSearchParams(location.search),env=q.get('env')==='pre'?'pre':'test';
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
  const ago=()=>{const d=new Date(today()+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-29);return d.toISOString().slice(0,10);};
  let definitions=[],page=1;
  const fields=[['preconditions','前置条件'],['data_refs','测试数据'],['steps','操作步骤'],['expected','预期结果'],['ui_assertions','UI断言'],['source_assertions','来源与数据断言'],['automation_condition','自动化条件'],['partner_platform','协同端'],['locator_strategy','定位策略'],['reset','清理与重置'],['source','需求来源与页码'],['notes','备注']];
  function render(){
    const text=$('ui-search').value.toLowerCase().trim(),platform=$('ui-platform').value,req=$('ui-requirement').value,story=$('ui-story').value,priority=$('ui-priority').value,condition=$('ui-condition').value;
    const matches=definitions.filter(c=>(!platform||c.platform===platform)&&(!req||c.requirement===req)&&(!story||c.story===story)&&(!priority||c.priority===priority)&&(!text||[c.case_id,c.title,c.expected,c.steps].join(' ').toLowerCase().includes(text))&&(!condition||condition==='clarify'&&c.automation_condition.startsWith('待产品')||condition==='fault'&&/注入|故障/.test(c.automation_condition)||condition==='device'&&c.partner_platform!=='无'));
    const pages=Math.max(1,Math.ceil(matches.length/20));page=Math.min(page,pages);
    $('ui-summary').innerHTML=[['匹配用例',matches.length],['已执行',0],['待产品确认',matches.filter(c=>c.automation_condition.startsWith('待产品')).length],['通过率','—']].map(([label,n])=>`<span>${label}<b>${n}</b></span>`).join('');
    $('ui-cases').innerHTML=matches.slice((page-1)*20,page*20).map(c=>`<details class="ui-case" id="${esc(c.case_id)}" data-case-id="${esc(c.case_id)}"><summary><span class="ui-id">${esc(c.case_id)}</span><span><strong>${esc(c.title)}</strong><small>${esc(c.requirement)} · ${esc(c.story)} · ${esc(c.platform)}${c.partner_platform!=='无'?' · 协同 '+esc(c.partner_platform):''}</small></span><span class="ui-priority">${esc(c.priority)}</span><span class="state unexecuted">未执行</span></summary><div class="ui-case-body"><dl>${fields.filter(([key])=>c[key]).map(([key,label])=>`<dt>${label}</dt><dd>${esc(c[key])}</dd>`).join('')}</dl></div></details>`).join('')||'<div class="empty-ui">没有匹配用例</div>';
    $('ui-case-count').textContent=`${matches.length} 条匹配用例`;$('page-label').textContent=`${page} / ${pages}`;$('previous-page').disabled=page<=1;$('next-page').disabled=page>=pages;
  }
  function reset(){for(const id of ['ui-search','ui-requirement','ui-story','ui-priority','ui-condition'])$(id).value='';$('ui-platform').value='mac';page=1;render();}
  function tab(executions){$('definition-pane').hidden=executions;$('execution-pane').hidden=!executions;$('tab-definitions').setAttribute('aria-selected',String(!executions));$('tab-executions').setAttribute('aria-selected',String(executions));}
  for(const e of ['test','pre']){const url=new URL(location.href);url.searchParams.set('env',e);$('env-'+e).href=url.href;$('env-'+e).setAttribute('aria-current',e===env?'page':'false');}
  const portal=new URLSearchParams({env,from:q.has('from')?q.get('from'):ago(),to:q.has('to')?q.get('to'):today()});
  $('brand').href=$('back-portal').href='index.html?'+portal;
  $('execution-range').textContent=`${env.toUpperCase()} 环境 · ${portal.get('from')||'最早'} 至 ${portal.get('to')||'最新'}。可返回报告中心调整报告日期。`;
  $('ui-scope').textContent=`${env.toUpperCase()} · 用例定义适用于对应环境，实际执行须绑定该环境客户端、账号与数据。当前暂无执行记录。`;
  $('tab-definitions').onclick=()=>tab(false);$('tab-executions').onclick=()=>tab(true);
  for(const id of ['ui-search','ui-platform','ui-requirement','ui-story','ui-priority','ui-condition'])$(id).addEventListener(id==='ui-search'?'input':'change',()=>{page=1;render();});
  $('reset-ui-filters').onclick=reset;$('previous-page').onclick=()=>{page--;render();};$('next-page').onclick=()=>{page++;render();};
  fetch('data/ui-cases.json',{credentials:'omit',cache:'no-store'}).then(r=>{if(!r.ok)throw Error('无法读取UI用例');return r.json();}).then(value=>{
    if(value.schema!=='agent_ui.case_definitions.v1'||!Array.isArray(value.cases))throw Error('UI用例定义格式错误');definitions=value.cases;
    for(const [id,key]of [['ui-requirement','requirement'],['ui-story','story']])for(const s of [...new Set(definitions.map(c=>c[key]))].sort())$(id).add(new Option(s,s));
    $('definition-date').textContent='定义更新 '+value.updated_at;reset();
  }).catch(error=>{$('load-error').hidden=false;$('load-error').textContent=error.message;});
})();
