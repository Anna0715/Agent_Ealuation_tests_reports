const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function installModelSelector({catalog,getRows,openReview,matchesFailure,env}){
 if(catalog?.contract!=='agent_evaluation.model_reports.v1'||!catalog.profiles?.length)return null;
 const profiles=catalog.profiles,keys=new Set(profiles.map(p=>p.id)),requested=[...new Set((new URL(location.href).searchParams.get('models')||'').split(',').filter(Boolean))];
 let unavailable=requested.some(k=>!keys.has(k));
 let selected=requested.filter(k=>keys.has(k));
 if(!selected.length)selected=[catalog.default_model||profiles[0].id];
 const picker=document.createElement('details');picker.id='agent-model-selector';picker.innerHTML='<summary aria-label="选择评测模型（可多选）"><span></span></summary><div class="eg-model-options" role="group" aria-label="评测模型">'+profiles.map(p=>`<label><input type="checkbox" value="${p.id}"><span><b>${esc(p.label)}</b><small>${esc(p.latest_version||'版本未采集')}</small></span></label>`).join('')+'<small class="eg-model-hint">单选查看对应模型的最新报告，多选并列比较指标。</small></div>';
 const refresh=()=>{const label=unavailable?'该模型暂无评测报告':selected.length===1?'评测模型：'+profiles.find(p=>p.id===selected[0]).label:'评测模型：已选 '+selected.length+' 项';const text=picker.querySelector('summary span');if(text.textContent!==label)text.textContent=label;for(const input of picker.querySelectorAll('input'))input.checked=!unavailable&&selected.includes(input.value);};refresh();
 picker.addEventListener('change',e=>{if(e.target.type!=='checkbox')return;
  const next=[...picker.querySelectorAll('input:checked')].map(n=>n.value);if(!next.length){refresh();return;}selected=next;unavailable=false;
  const u=new URL(location.href);u.searchParams.set('models',selected.join(','));for(const key of ['view','metric','metricFailures','resultStatus','modelCase'])u.searchParams.delete(key);u.hash='charts';history.replaceState(history.state,'',u);refresh();window.dispatchEvent(new Event('agent-model-selection'));
 });
 document.addEventListener('pointerdown',e=>{if(!picker.contains(e.target))picker.open=false;});picker.addEventListener('keydown',e=>{if(e.key==='Escape'){picker.open=false;picker.querySelector('summary').focus();}});
 const browserRoot=document.createElement('div');browserRoot.id='agent-model-result-browser';let browser=null,renderKey='';
 function fitReport(){
  if(!browserRoot.isConnected)return;
  let bottom=innerHeight-16,bar=document.querySelector('a[href*="allurereport.org"]')?.parentElement;
  for(let i=0;bar&&i<3;i++,bar=bar.parentElement){const box=bar.getBoundingClientRect();if(box.top>innerHeight/2&&box.width>innerWidth*.6)bottom=Math.min(bottom,box.top-16);}
  const height=Math.max(200,Math.floor(bottom-browserRoot.getBoundingClientRect().top)),value=height+'px';
  if(browserRoot.style.getPropertyValue('--agent-model-browser-height')!==value)browserRoot.style.setProperty('--agent-model-browser-height',value);
 }
 window.addEventListener('resize',fitReport);
 const controls=document.createElement('div');controls.className='case-filters';controls.innerHTML='<input type="search" aria-label="搜索模型测试报告" placeholder="搜索用例编号、场景或判定原因"><button type="button">清除筛选</button>';
 controls.querySelector('input').oninput=()=>renderBrowser(true);controls.querySelector('button').onclick=()=>{controls.querySelector('input').value='';if(browser)browser.status='';const u=new URL(location.href);u.searchParams.delete('metric');u.searchParams.delete('metricFailures');history.replaceState(history.state,'',u);renderBrowser(true);};
 function renderBrowser(force=false){
  if(!browser){const api=window.AgentTestBrowser;
   browser=new api.ResultBrowser({root:browserRoot,controls,groupBy:r=>[r.requirement||r.module||'业务用例',r.suite||'用例'],
    detail:(row,tab,slot)=>{
     if(tab==='overview'){
      slot.innerHTML=`<section class="rb-meta-block"><h3>执行信息</h3>${api.executionFields(row,[['模型',row.model],['版本',row.prompt_version||'未采集'],['实际执行时间',api.time(row.executed_at)],['来源报告',row.source.id]])}</section><section class="rb-description"><h3>当前结论</h3><p>${esc(row.current_reason||row.reason)}</p></section>`;
      const f=document.createElement('iframe');f.className='rb-evidence-frame';f.title=row.case_id+' 完整执行证据';f.src=row.evidence_url;f.referrerPolicy='no-referrer';slot.append(f);
     }else if(tab==='history')slot.innerHTML='<p class="rb-note">原执行和人工审计保留在本次来源报告，模型切换不创建新执行。</p><a href="'+esc(row.source_case_url)+'">查看原报告与复核审计</a>';
     else slot.innerHTML='<p class="rb-note">完整回答、请求响应、Trace和附件保留在概览中的原始执行证据。</p>';
    },
    statusControl:r=>window.AgentReviewControls.select({...r,status:r.current_status||r.status},{title:'在对应模型的原始报告中复核'}),
    onSelect:id=>{const u=new URL(location.href);if(id)u.searchParams.set('modelCase',id);else u.searchParams.delete('modelCase');history.replaceState(history.state,'',u);}});
   browserRoot.addEventListener('change',e=>{const select=e.target.closest('[data-inline-review-status]');if(!select)return;const row=getRows(selected[0]).find(r=>r.case_id===select.dataset.inlineReviewStatus);if(row){const value=select.value;select.value=row.current_status||row.status;openReview(row,value);}});
  }
  const rows=getRows(selected[0]);const q=controls.querySelector('input').value.toLowerCase();const u=new URL(location.href);const metric=u.searchParams.get('metricFailures')==='1'?u.searchParams.get('metric')||'overall':'';
  const signature=JSON.stringify([selected,metric,q,rows.map(r=>[r.case_id,r.current_status||r.status,r.current_reason])]);
  if(!force&&signature===renderKey)return;renderKey=signature;
  const matches=rows.filter(r=>(!q||[r.case_id,r.title,r.reason,r.current_reason].join(' ').toLowerCase().includes(q))&&(!metric||matchesFailure(r,metric)));
  browser.update(matches,rows);const id=u.searchParams.get('modelCase');if(id&&!browser.selected)browser.select(id,false);
 }
 window.addEventListener('message',e=>{if(e.origin!==location.origin||e.data?.type!=='agent-report:height'||!Number.isFinite(e.data.height))return;const f=browserRoot.querySelector('iframe');if(f&&e.source===f.contentWindow)f.style.height=Math.min(150000,Math.max(350,e.data.height+16))+'px';});
 return {
  mount(nav){if(nav.parentElement){nav.parentElement.dataset.modelNavHost='';const tools=document.querySelector('.requirement-tools');let bar=nav.parentElement;while(bar&&tools&&!bar.contains(tools))bar=bar.parentElement;if(bar&&bar!==document.body&&bar.id!=='app')bar.dataset.modelNavBar='';if(tools?.parentElement)tools.parentElement.dataset.modelNavActions='';}if(picker.parentElement!==nav.parentElement)nav.after(picker);refresh();},
  get profiles(){return unavailable?[]:selected.map(id=>profiles.find(p=>p.id===id));},
  get unavailable(){return unavailable;},
  get multi(){return selected.length>1;},
  get isReport(){return selected.length===1&&new URL(location.href).searchParams.get('view')==='cases';},
  get key(){return selected.join(',');},
  rows:id=>getRows(id),
  renderReport(container){if(browserRoot.parentElement!==container)container.append(browserRoot);renderBrowser();fitReport();},
  detachReport(){browserRoot.remove();},
 };
}
