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

There is no Agent regression entry or automatic regression selection/sync/run.
The independent Agent and UI requirement Excel libraries remain the active
sources, one requirement per sheet. Previous libraries and URLs are retained only
as history and audit.

The homepage keeps native Allure status badges, charts and colored statistics.
Every selected historical execution is displayed in full inside the new case:
steps, actual answers, expected results, request/response evidence and screenshots.
Original source links are supplementary. Old filter-hidden attributes are removed
during import, and a missing execution article blocks publication.

Cloud review uses the original report identities. The latest saved review/reset
is applied consistently to details, groups, filters and homepage counts after
authenticated synchronization; the original execution and audit remain intact.

Tool duration is displayed per invocation when timing evidence exists. Missing
historical timings are labeled 未采集.
