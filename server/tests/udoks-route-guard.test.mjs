import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PRIVATE_PAGES = [
  'platform/index.html',
  'platform/editor.html',
  'platform/udok.html'
];

test('every private UDOKS studio page loads the session guard before page scripts', async () => {
  for (const relativePath of PRIVATE_PAGES) {
    const html = await readFile(path.join(ROOT, relativePath), 'utf8');
    const supabase = html.indexOf('src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"');
    const config = html.indexOf('src="udoks-config.js"');
    const guard = html.indexOf('src="session-guard.js"');
    assert.ok(supabase >= 0, relativePath + ' must load the Supabase client');
    assert.ok(config > supabase, relativePath + ' must load public config after Supabase');
    assert.ok(guard > config, relativePath + ' must load the session guard after config');
    assert.match(html, /html\.udoks-auth-pending\s+body\s*\{\s*visibility\s*:\s*hidden\s*\}/);
  }
});

test('inline studio scripts parse without executing browser code', async () => {
  for (const relativePath of PRIVATE_PAGES) {
    const html = await readFile(path.join(ROOT, relativePath), 'utf8');
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
      .filter(match => !/\bsrc\s*=/.test(match[1]))
      .map(match => match[2])
      .filter(source => source.trim());
    assert.ok(inline.length > 0, relativePath + ' should contain its studio application script');
    inline.forEach((source, index) => {
      assert.doesNotThrow(() => new vm.Script(source, { filename: relativePath + '#inline-' + index }));
    });
  }
});

test('shared guard restricts bearer-token destinations and avoids recursive sign-out in auth callbacks', async () => {
  const guard = await readFile(path.join(ROOT, 'platform/session-guard.js'), 'utf8');
  assert.match(guard, /allowedApiOrigins/);
  assert.match(guard, /UDOKS blocked an API request to an unconfigured or insecure origin/);
  assert.match(guard, /redirect:\s*'error'/);

  const callback = guard.match(/client\.auth\.onAuthStateChange\(\(event, session\) => \{([\s\S]*?)\n    \}\);/);
  assert.ok(callback, 'auth state callback should be present');
  assert.doesNotMatch(callback[1], /expireSession\\s*\\(|client\\.auth\\.signOut\\s*\\(/);
  assert.match(callback[1], /goToAuth\('session-expired'\)/);
});
