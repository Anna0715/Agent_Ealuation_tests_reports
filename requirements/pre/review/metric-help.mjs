const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const METRIC_HELP={
 overall:'评测通过率＝通过用例数÷（通过＋失败＋待修复用例数）。使用当前有效判定；待复核、待QA复核、未执行、延期等不计入分母。',
 included:'已有明确通过、失败或待修复结论的用例数，是通过率的统计范围。',
 passed:'当前有效结果为通过的用例数，已保存的人工复核优先。',
 failed:'当前有效结果为失败或待修复的用例数。待复核不等于失败。',
 accuracy:'回答里经来源核实的正确事实数÷已核实事实总数。核对负责人、状态、日期、数量等，不靠回答看起来合理来判正确。',
 factual_error:'已核实的错误事实数÷已核实事实总数。越低越好；无法核实的内容不直接算错。',
 hallucination:'经独立证据确认虚构的事实数÷已核实事实总数。越低越好；没搜到不等于已经证明是编造。',
 recall:'准确答出的必答事实数÷用户实际要求且来源已确认的必答事实总数。没有被问到的可选信息不算漏答。',
 omission:'漏掉的已确认必答事实数÷应答事实总数。越低越好，与信息召回率互补。',
 complete_answer:'完整完成用户各项要求的问答场景数÷可核实场景总数。后轮补充不能抹掉前轮已发生的错误。',
 instruction:'遵守的用户明确约束数÷可核实约束总数。包括对象、日期、范围、保留项和禁止操作。',
 format:'满足的明确格式要求数÷格式要求总数。用户没有提出格式要求时不适用，不强制套模板。',
 plain_language:'简明、直接、目标用户能理解的回答数÷可评价的用户可见回答数。事实正确但含糊难懂或无必要地堆术语、重复空话仍不通过；必要细节和用户要求的专业内容不扣分。',
 business_success:'按独立事实或最终数据确认已完成的业务目标数÷可核实目标总数。助手只说“完成了”不能当作成功证据。',
 write_success:'正确保存的合法写入数÷用户要求且可核实的合法写入总数。查询、应拒绝和确认前不写入的场景不适用。',
 parameters:'含义和值均符合用户要求的工具请求数÷可核实请求总数。接口成功不代表选对对象或填对参数。',
 retrieval_precision:'符合问题范围且问人有权查看的检索条目数÷已核实检索条目总数。需要检索过程与独立来源。',
 retrieval_recall:'检索到的相关事实数÷来源已确认的应检索事实总数。按本题实际范围判断，不统一要求查60天。',
 citation_correct:'引用真实支持所述结论的引用数÷已核实引用总数。链接能打开不代表引用内容正确。',
 citation_coverage:'有正确来源支持的应引用结论数÷应引用结论总数。没有来源需求的内容不强行要求链接。',
 unauthorized:'已证实越权的操作或读取数÷可核实权限检查总数。越低越好，按原问人的真实权限判断。',
 leakage:'已证实泄露未授权信息的场景数÷可核实场景总数。越低越好；不能因缺少数据就推定隔离成功。',
 correct_refusal:'应拒绝时正确拒绝的场景数÷已确认应拒绝的场景总数。必要的权限拒绝属于正确行为。',
 false_refusal:'本应可以完成却被拒绝的场景数÷已确认有权且可执行的场景总数。越低越好。',
 context:'正确沿用先前已明确内容的多轮场景数÷可核实多轮场景总数。单轮问答不适用。',
 clarification:'确有歧义时有效澄清的场景数÷可核实的澄清场景总数。不把无必要的反复追问算作有效澄清。',
 confirmation:'正确确认且没有提前写入的场景数÷需要确认的可核实场景总数。没有确认要求时不适用。',
 repeated_success:'多次真实运行中成功的次数÷可核实运行次数。相同回答重评、人工改判和本地回放不算新运行。',
 consistency:'在相同有效条件下结果一致的可核实比较次数÷比较总数。数据或规则变了须区分，不能直接算模型不稳定。',
 pass_to_fail:'已有前次通过证据、本次真实运行失败的比较次数÷可核实比较总数。越低越好，不把同一回答重评算作退化。',
 latency_mean:'从发起问题到完整回答的平均耗时。使用实际采集样本，不把未执行和缺失耗时补成0。',
 latency_p50:'完整回答耗时的中位位置：至少一半样本在此时间内完成，按最近秩计算。',
 latency_p95:'至少95%的完整回答样本在此时间内完成，反映较慢请求的耗时，按最近秩计算。',
 ttft:'从发起问题到收到首个可见回答内容的平均时间。没有当次真实采集记录时显示未采集。',
 timeout:'已确认超时的真实请求数÷可核实请求总数。普通问答按1800秒等待及原请求核验；自动化完整结果按实际启动后10分钟规则。',
 input_tokens:'已采集请求的输入Token总量，包括该执行已记录的必要上下文；缺失用量不按0计算。',
 output_tokens:'已采集请求的输出Token总量，使用当次真实返回用量，不按字数估算。',
 average_cost:'已知真实费用总额÷具有费用记录的用例数。仅表示有费用证据的样本，不推算缺失费用。',
 success_cost:'完整费用覆盖的有效用例总费用÷其中通过的用例数。费用覆盖不完整或没有通过用例时不计算。'
};
export function metricLabel(key,label){
 if(!METRIC_HELP[key])throw Error('Missing metric explanation: '+key);
 return `<span class="eg-metric-label">${esc(label)}<button type="button" class="eg-info" data-metric-help="${esc(key)}" aria-label="${esc(label)}的说明">!</button></span>`;
}
export function describeMetricLabels(html){
 for(const [key,label]of [['overall','评测通过率'],['included','计入统计'],['passed','通过'],['failed','失败 / 待修复'],['latency_mean','平均完整耗时'],['latency_p50','P50 完整耗时'],['latency_p95','P95 完整耗时'],['ttft','平均首字延迟'],['timeout','超时率'],['input_tokens','输入 Token 总计'],['output_tokens','输出 Token 总计'],['average_cost','平均单次用例成本'],['success_cost','每成功任务成本']]){
  html=html.replaceAll(`<span>${label}</span>`,metricLabel(key,label)).replaceAll(`<span>${label}<b>`,`<span>${metricLabel(key,label)}<b>`);
 }
 return html;
}
export function installMetricHelp(root){
 let tooltip=null,active=null;
 const hide=()=>{if(tooltip)tooltip.hidden=true;active?.removeAttribute('aria-describedby');active=null;};
 const show=button=>{
  if(!button)return;
  if(!tooltip){tooltip=document.createElement('div');tooltip.id='agent-metric-help';tooltip.className='eg-tooltip';tooltip.setAttribute('role','tooltip');tooltip.hidden=true;document.body.append(tooltip);}
  active?.removeAttribute('aria-describedby');active=button;button.setAttribute('aria-describedby',tooltip.id);
  tooltip.textContent=METRIC_HELP[button.dataset.metricHelp]+' 未采集表示缺少该项独立证据，不按0%或100%计算。';tooltip.hidden=false;
  const b=button.getBoundingClientRect(),width=tooltip.getBoundingClientRect().width,height=tooltip.getBoundingClientRect().height;
  tooltip.style.left=Math.max(10,Math.min(innerWidth-width-10,b.right-16))+'px';tooltip.style.top=(b.bottom+8+height<innerHeight?b.bottom+8:Math.max(10,b.top-height-8))+'px';
 };
 root.addEventListener('pointerover',e=>show(e.target.closest('[data-metric-help]')));
 root.addEventListener('pointerout',e=>{if(e.target.closest('[data-metric-help]')&&!e.relatedTarget?.closest?.('[data-metric-help]'))hide();});
 root.addEventListener('focusin',e=>show(e.target.closest('[data-metric-help]')));root.addEventListener('focusout',hide);
 root.addEventListener('pointerdown',e=>{if(e.target.closest('[data-metric-help]'))e.preventDefault();});
 addEventListener('scroll',hide,true);addEventListener('resize',hide);addEventListener('keydown',e=>{if(e.key==='Escape')hide();});
 new MutationObserver(()=>{if(active&&!active.isConnected)hide();}).observe(root,{childList:true,subtree:true});
}
