// A42 (A2 row 5): an empty search says per source whether it was an HTTP
// error, a block page or a true "nothing found".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { emptyCause, describeEmpty } from '../app/lib/server/searchOutcome.ts';

test('an HTTP error is told apart from an empty page', () => {
  assert.equal(emptyCause({ status: 429, body: '' }, 'html'), 'http_error');
  assert.equal(describeEmpty('duckduckgo', { status: 503, body: 'x' }, 'html'), 'duckduckgo: HTTP 503');
});

test('a challenge page is "blocked", not "0 results"', () => {
  assert.equal(emptyCause({ status: 202, body: '<html></html>' }, 'html'), 'blocked');
  assert.equal(emptyCause({ status: 200, body: '<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>' }, 'html'), 'blocked');
  assert.match(describeEmpty('duckduckgo', { status: 202, body: '' }, 'html'), /^duckduckgo: blocked \(HTTP 202/);
});

test('a page that says nothing matched is a true empty result', () => {
  assert.equal(emptyCause({ status: 200, body: '<div class="no-results">No results found for zzqx</div>' }, 'html'), 'empty');
  assert.equal(emptyCause({ status: 200, body: '<rss version="2.0"><channel></channel></rss>' }, 'rss'), 'empty');
  assert.equal(emptyCause({ status: 200, body: '{"query":{"search":[]}}' }, 'json'), 'empty');
  assert.match(describeEmpty('wikipedia', { status: 200, body: '{}' }, 'json'), /searched and found nothing/);
});

test('a page that is neither is reported as not recognised, with its size', () => {
  assert.equal(emptyCause({ status: 200, body: '<html><body>new layout</body></html>' }, 'html'), 'unrecognised');
  assert.equal(emptyCause({ status: 200, body: '<html>sign in</html>' }, 'rss'), 'unrecognised');
  assert.equal(emptyCause({ status: 200, body: '<html>' }, 'json'), 'unrecognised');
  assert.match(describeEmpty('wikipedia', { status: 200, body: '<html>' }, 'json'), /6-character page/);
  assert.match(describeEmpty('x', null, 'html'), /cause not known/);
});

test('the search records the cause for every source', () => {
  const search = fs.readFileSync(new URL('../app/lib/server/webSearch.ts', import.meta.url), 'utf8');
  assert.match(search, /describeEmpty\(name, seen\.page, kind\)/);
  for (const source of ['duckduckgo', 'duckduckgo-lite', 'google-news', 'wikipedia']) {
    assert.match(search, new RegExp(`attempt\\('${source}', '(html|rss|json)'`));
  }
});
