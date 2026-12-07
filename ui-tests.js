/* Case definitions have no fabricated execution/review identity. */
(() => {
  'use strict';
  const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const q=new URLSearchParams(location.search),env=q.get('env')==='pre'?'pre':'test';
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
  const ago=()=>{const d=new Date(today()+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-29);return d.toISOString().slice(0,10);};
  let definitions=[],page=1,browser=null,caseIdFilter=null;
  document.body.classList.add('ui-split');
  const fields=[['preconditions','前置条件'],['data_refs','测试数据'],['steps','操作步骤'],['expected','预期结果'],['ui_assertions','界面检查'],['source_assertions','来源核验'],['automation_condition','自动化条件'],['partner_platform','协同端'],['reset','清理与重置'],['source','需求来源与页码'],['notes','备注']];
  function render(){
    if(!caseIdFilter){const root=document.createElement('details');$('definition-pane').querySelector('.case-filters').insertBefore(root,$('ui-platform'));caseIdFilter=new window.AgentTestBrowser.CaseIdFilter(root,()=>{page=1;render();});}
    caseIdFilter.setRows(definitions);
    const text=$('ui-search').value.toLowerCase().trim(),platform=$('ui-platform').value,req=$('ui-requirement').value,story=$('ui-story').value,priority=$('ui-priority').value,condition=$('ui-condition').value;
    const matches=definitions.filter(c=>(!caseIdFilter.selected.size||caseIdFilter.selected.has(c.case_id))&&(!platform||c.platform===platform)&&(!req||c.requirement===req)&&(!story||c.story===story)&&(!priority||c.priority===priority)&&(!text||[c.case_id,c.title,c.expected,c.steps].join(' ').toLowerCase().includes(text))&&(!condition||condition==='clarify'&&c.automation_condition.startsWith('待产品')||condition==='fault'&&/注入|故障/.test(c.automation_condition)||condition==='device'&&c.partner_platform!=='无'));
    const pages=Math.max(1,Math.ceil(matches.length/20));page=Math.min(page,pages);
    $('ui-summary').innerHTML=[['匹配用例',matches.length],['已执行',0],['待产品确认',matches.filter(c=>c.automation_condition.startsWith('待产品')).length],['通过率','—']].map(([label,n])=>`<span>${label}<b>${n}</b></span>`).join('');
    if(!browser){
      const root=document.createElement('div');root.id='ui-result-browser';$('ui-cases').appendChild(root);
      browser=new window.AgentTestBrowser.ResultBrowser({root,controls:$('definition-pane').querySelector('.case-filters'),groupBy:c=>[c.requirement,c.story],
        detail:uiDetail,onSelect:id=>{const url=new URL(location.href);if(id)url.searchParams.set('case',id);else url.searchParams.delete('case');history.replaceState(null,'',url);}});
    }
    const rows=matches.map(c=>({...c,execution_state:'not_executed',scenario:window.AgentBusinessView.readable(c.title)}));browser.update(rows,rows);
    const id=q.get('case');if(id&&!browser.selected)browser.select(id,false);
    $('ui-case-count').textContent=`${matches.length} 条匹配用例`;$('page-label').textContent=`${page} / ${pages}`;$('previous-page').disabled=page<=1;$('next-page').disabled=page>=pages;
  }
  function uiDetail(row,tab,slot){
    const api=window.AgentTestBrowser;
    if(tab==='overview'){
      slot.innerHTML=`<section class="rb-meta-block"><h3>执行信息</h3>${api.fields([['环境',env.toUpperCase()+'（执行时绑定）'],['适用端',row.platform],['协同端',row.partner_platform],['执行记录','尚未执行']])}</section><section class="rb-meta-block"><h3>用例信息</h3>${api.fields([['用例编号',row.case_id],['引用对象','尚未执行'],['需求',row.requirement],['需求场景',window.AgentBusinessView.readable(row.story)],['优先级',row.priority]])}</section><section class="rb-description"><h3>用例内容</h3><dl class="rb-definition">${fields.filter(([key])=>row[key]).map(([key,label])=>`<div><dt>${label}</dt><dd>${api.esc(window.AgentBusinessView.readable(row[key]))}</dd></div>`).join('')}</dl></section>`;
    }else if(tab==='environments')slot.innerHTML=`<section class="rb-meta-block"><h3>执行前置与设备</h3>${api.fields([['环境',env.toUpperCase()],['端',row.platform],['协同端',row.partner_platform],['自动化条件',window.AgentBusinessView.readable(row.automation_condition)]])}</section><p>${api.esc(window.AgentBusinessView.readable(row.preconditions))}</p><p class="rb-note">上述为待运行条件，尚未采集客户端版本与实际执行证据。</p>`;
    else slot.innerHTML='<p class="rb-note">'+({history:'本用例尚未执行，没有执行或人工复核历史。定义更新日期不计为执行日期。',retries:'本用例尚未执行，没有重试记录。',attachments:'本用例尚未执行，没有执行截图或附件证据。数据需求见概览中的测试数据与自动化条件。'})[tab]+'</p>';
  }
  function reset(){for(const id of ['ui-search','ui-requirement','ui-story','ui-priority','ui-condition'])$(id).value='';$('ui-platform').value='mac';if(browser)browser.status='';caseIdFilter?.reset();page=1;render();}
  function tab(executions){document.body.classList.toggle('ui-split',!executions);$('definition-pane').hidden=executions;$('execution-pane').hidden=!executions;$('tab-definitions').setAttribute('aria-selected',String(!executions));$('tab-executions').setAttribute('aria-selected',String(executions));}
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
    for(const [id,key]of [['ui-requirement','requirement'],['ui-story','story']])for(const s of [...new Set(definitions.map(c=>c[key]))].sort())$(id).add(new Option(window.AgentBusinessView.readable(s),s));
    $('definition-date').textContent='定义更新 '+value.updated_at;reset();
  }).catch(error=>{$('load-error').hidden=false;$('load-error').textContent=error.message;});
})();
