/* Load only the selected case's bound, sanitized evidence into this page. */
(() => {
 'use strict';
 const style=document.createElement('style');style.textContent='.bound-json-wrap{position:relative}.bound-json-wrap>button{float:right;margin:8px}.bound-json pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:65vh;overflow:auto}.bound-complete-evidence{margin-top:16px}';document.head.append(style);
 const sections=new WeakMap();
 function json(parent,title,value){const node=document.createElement('details');node.className='bound-json';node.dataset.evidenceJson='';const summary=document.createElement('summary');summary.textContent=title;node.append(summary);sections.set(node,value);parent.append(node);}
 function showJson(node){if(node.dataset.jsonLoaded)return;const wrap=document.createElement('div');wrap.className='bound-json-wrap';const button=document.createElement('button');button.type='button';button.dataset.copyBoundJson='';button.textContent='复制 JSON';const pre=document.createElement('pre');pre.textContent=JSON.stringify(sections.get(node),null,2);wrap.append(button,pre);node.append(wrap);node.dataset.jsonLoaded='true';}
 async function load(details){
  if(details.dataset.loaded||details.dataset.loading)return;
  details.dataset.loading='true';const body=details.querySelector('[data-bound-evidence-body]');body.textContent='正在加载本条用例的完整证据…';
  try{
   const response=await fetch(details.dataset.boundEvidence,{credentials:'omit',cache:'force-cache'});if(!response.ok)throw Error('证据暂时无法加载（'+response.status+'）');
   let bytes=new Uint8Array(await response.arrayBuffer());
   if(bytes[0]===31&&bytes[1]===139){if(typeof DecompressionStream!=='function')throw Error('当前浏览器不支持压缩证据，请使用新版 Chrome 或 Safari');bytes=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());}
   const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
   if(hash!==details.dataset.sha256)throw Error('证据校验不一致，请刷新后重试');
   const value=JSON.parse(new TextDecoder().decode(bytes));if(value.stable_case_id!==details.dataset.caseId||value.environment!=='test'||value.family!=='regression')throw Error('证据与当前用例不一致');
   const record=value.execution_record||{},raw=value.specialized_source_record||{},meta=record.metadata||{};
   const receipts=[...(raw.api_receipts||raw.requests||[]),...(meta.post_execution_source_supplement?.api_receipts||[])];
   body.replaceChildren();const note=document.createElement('p');note.textContent='以下为本条用例当次保存的完整记录。补查接口的时间与原提问时间分别保留。';body.append(note);
   if(receipts.length){const heading=document.createElement('h4');heading.textContent='接口请求与响应';body.append(heading);receipts.forEach((r,i)=>json(body,(i+1)+'、'+(r.method||'POST')+' '+(r.path||r.label||'接口'),r));}
   if(meta.post_execution_source_supplement)json(body,'任务详情补查及原创建回执',meta.post_execution_source_supplement);
   json(body,'完整执行步骤与实际回答',meta.turns||[]);json(body,'完整独立来源与工具记录',record);json(body,'本例执行时的定义与预期',value.current_definition);json(body,'本例专用接口与运行记录',raw);
   details.dataset.loaded='true';
  }catch(error){body.textContent=error.message;const retry=document.createElement('button');retry.type='button';retry.textContent='重试加载';retry.onclick=()=>load(details);body.append(' ',retry);}
  finally{delete details.dataset.loading;requestAnimationFrame(()=>document.dispatchEvent(new Event('bound-evidence:loaded')));}
 }
 document.addEventListener('toggle',event=>{const node=event.target;if(!node.open)return;if(node.matches?.('details[data-bound-evidence]'))load(node);else if(node.matches?.('details[data-evidence-json]'))showJson(node);},true);
 document.addEventListener('click',async event=>{const button=event.target.closest('[data-copy-bound-json]');if(!button)return;event.preventDefault();event.stopPropagation();try{await navigator.clipboard.writeText(button.parentElement.querySelector('pre').textContent);button.textContent='已复制';}catch{button.textContent='复制失败，请手动复制';}});
})();
