# Agent Reports

Report center: https://anna0715.github.io/Agent_Ealuation_tests_reports/index.html

Requirement reports use the native Allure 3.33.0 template with three entries:
AI助手 agent测试, AI助手 E2E tests(mac), and AI助手 E2E tests(ios).
The fixed latest-result URLs are `requirements/test/` and `requirements/pre/`.
The report homepage defaults to TEST; actual execution environments and clients
remain separate. Each requirement keeps its latest real execution and original
evidence. Cases without an execution are shown separately from pending review.

Internal pages use a grouped case tree on the left and selected-case details on
the right, with overview, history, retries, attachments and environment tabs.

The previous date/module template remains available at `regression/index.html`.
Its date window defaults to today's Asia/Tokyo 00:00 to tomorrow's 00:00. Explicit
historical date/hour routes, original report identities, evidence and authorized
cloud reviews remain available. Old root URLs with date or case parameters route
to this regression template.

Requirement definitions live in separate Agent and UI Excel libraries, one
requirement per sheet. The private source workspace automatically selects
representative definitions into its full regression library and retains a source
mapping. This publication reorganizes saved results; it does not run business
cases or fabricate new regression/iOS executions.

Cloud review uses the original report identities. The latest saved review/reset
is applied consistently to details, groups, filters and homepage counts after
authenticated synchronization; the original execution and audit remain intact.

Tool duration is displayed per invocation when timing evidence exists. Missing
historical timings are labeled 未采集.
