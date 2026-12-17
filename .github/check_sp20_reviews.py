"""Reject a stale review shell even when a publisher bypasses the local builder."""
import json
import re
from html.parser import HTMLParser
from pathlib import Path


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.digests = []
        self.ids = []

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == 'body':
            self.digests.append(fields.get('data-source-digest'))
        match = re.fullmatch(r'failure-test-(.+)', fields.get('id') or '')
        if match:
            self.ids.append(match[1])


def check(source):
    identity = source['identity']
    report = identity['report_id']
    if not re.fullmatch('review-[0-9a-f]{24}', report) or identity['environment'] != 'test':
        raise ValueError('Invalid SP20 review identity')
    root = Path('reports/test') / report / 'cloud-review/current'
    if source['assets_url'] != f'/Agent_Ealuation_tests_reports/{root}/':
        raise ValueError(f'Wrong review URL for {report}')
    base = json.loads((root / 'report-base.json').read_bytes())
    config = json.loads((root / 'config.json').read_bytes())
    page = Page()
    page.feed((root / 'index.html').read_text(encoding='utf-8'))
    page.close()
    if (base['identity'] != identity or page.digests != [identity['source_digest']]
            or any(config[k] != identity[k] for k in ('source_digest', 'report_id'))):
        raise ValueError(f'HTML, data and configuration must be from the same run for {report}')
    ids = sorted(row['case_id'] for row in base['rows'])
    if (not ids or len(ids) != len(set(ids)) or ids != sorted(source['case_ids'])
            or ids != sorted(page.ids)):
        raise ValueError(f'Review cases differ from the report for {report}')
    print(f'{report} verified {len(ids)} review cases')


catalog = Path('regression/test/sp20-20261217/review/model-reports.json')
if catalog.is_file():
    sources = json.loads(catalog.read_bytes())['sources']
    if not sources:
        raise ValueError('Missing SP20 review sources')
    for source in sources:
        check(source)
