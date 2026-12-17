(() => {
  const current = new URL(location.href);
  if ((current.searchParams.get('env') || 'test').toLowerCase() !== 'test') return;
  const path = current.searchParams.has('report_version')
    ? './test/agent/'
    : './test/sp20-20261217/agent/';
  const target = new URL(path, current);
  target.search = current.search;
  target.searchParams.set('env', 'test');
  target.hash = current.hash;
  document.documentElement.dataset.regressionRedirect = 'true';
  location.replace(target.href);
})();
