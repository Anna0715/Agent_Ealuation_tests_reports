# AI助手项目接入

本机项目：`/Users/barry/Desktop/Agent-Evaluation`。读取其最新AGENTS.md与适用`.cursor/rules/`；共享报告规范为`/Users/barry/.codex/report-standards/standard.json`，本技能不保存旧快照。

需求Agent、UI分开存于`test_data/ai_assiatant/requirements/AI助手需求Agent用例.xlsx`和`AI助手需求UI用例.xlsx`，一需求一个sheet；机器定义在同目录`catalog.json`、`ui-definitions.json`。需求来源在`sources/`，定义审计在`history/`。

用户2026-12-14要求：“AI自动化任务推荐模版和监控汇报”需求用例只需TEST；核心回归补齐TEST、PRE并同步全量回归库，本轮只执行TEST。这明确更新了先前取消Agent回归的范围，应用到本需求及其核心同步；不自动恢复其他废弃用例或执行PRE。

Agent全量库为`test_data/ai_assiatant/AI助手测试集.xlsx`。核心回归按环境准备并保留到需求例的映射；不能把需求历史执行当成回归新执行。

需求维护入口`tools/sync_requirement_cases.py`及Artifact Tool构建器可能仍禁用回归；先读当前参数和副作用，不靠一个布尔值把全部历史重新同步。窄补丁保留其他sheet与人工编辑，检测并发摘要，保存安装审计。

项目特有判定与执行条件从当前模块读取：

- `task_priority.py`：用户2026-12-14确认任务0=中、1=高、2=低；项目、用例P0/P1和附件文字等级独立。
- `overdue.py`及最新人工复核：只有进行中、有效截止时间严格早于本次时刻才算逾期。`completion_date.py`：超过本次时刻加10自然年的计划截止按长期无具体日期。
- 每例核验空新会话，后续留在本例；只读记忆检查不重设偏好。BatchSessionRecorder每5例及结束保存独立记录，执行和裁判各不超过20并发，裁判max。
- 写入、自动化用本轮独立夹具；自动化观察结束暂停保留，实际启动10分钟无完整结果按最新规则失败并留真实Trace。
- TEST执行前拉取13仓test分支并锁SHA，保护用户工作区；SHA不证明部署。按环境认证取最新人工复核并提前跳过deferred。
- 消息/汇报来源只按本轮通信授权构造；消息核验同时关联SDK Console/客户端SDK日志，不能只凭HTTP或截图归责前端。
- UI用专用profile和C271D (2)，确认解锁、本轮临时防休眠PID，结束清理精确PID。录屏触点依据真实输入事件。

结果保存在`outputs/<batch>/`、独立JSON/JSONL及报告，不写回定义工作簿。固定需求报告沿用`/requirements/test/agent/`、`mac/`、`ios/`；历史身份及远端人工复核优先。发布使用test-reporting技能与当前共享规范。

控制类定义与问答类定义分别检查执行器契约：纯接口不添加虚假ask；自动化真实运行保留命名control及唯一runtime entity，裁判视图按当次实际模型输入建立问答轮次。裁判Gold必须绑定该例认证保存的人员、部门、会话、项目范围，不能因同批有其他人的汇报，就要求单人监控例总结所有人。日期和周期、原始结果及补证重评审计分开保留。
