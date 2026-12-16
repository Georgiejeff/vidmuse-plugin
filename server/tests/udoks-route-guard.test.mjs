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
    assert.match(html, /id="udoksSignOut"/, relativePath + ' must expose sign-out');
    assert.match(html, /window\.udoksSignOut/, relativePath + ' must use the shared sign-out handler');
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
  assert.doesNotMatch(callback[1], /expireSession\s*\(|client\.auth\.signOut\s*\(/);
  assert.match(callback[1], /goToAuth\('session-expired'\)/);
  assert.match(guard, /signout-local-only/);
  assert.match(guard, /signout-incomplete/);
  assert.match(guard, /A failed revalidation must fail closed/);
});

test('public auth profile lookup validates its API origin and refuses redirects carrying a bearer token', async () => {
  const auth = await readFile(path.join(ROOT, 'platform/auth.js'), 'utf8');
  assert.match(auth, /new URL\(api \+ '\/api\/me', location\.href\)/);
  assert.match(auth, /!target\.username && !target\.password && secureOrigin/);
  assert.match(auth, /credentials:\s*'omit'/);
  assert.match(auth, /redirect:\s*'error'/);
  assert.match(auth, /accountNotice\('The studio was closed, but local session clearing could not be confirmed/);
});


test('Supabase schema enables owner-scoped RLS and same-owner generation-job links', async () => {
  const schema = await readFile(path.join(ROOT, 'server/supabase-schema.sql'), 'utf8');
  assert.match(schema, /alter table public\.profiles enable row level security;/i);
  assert.match(schema, /alter table public\.projects enable row level security;/i);
  assert.match(schema, /alter table public\.generation_jobs enable row level security;/i);
  assert.match(schema, /create policy "Users read own profile"[\s\S]*?using \(auth\.uid\(\) = id\)/i);
  assert.match(schema, /create policy "Users manage own projects"[\s\S]*?using \(auth\.uid\(\) = owner_id\) with check \(auth\.uid\(\) = owner_id\)/i);
  assert.match(schema, /create policy "Users read own generation jobs"[\s\S]*?using \(auth\.uid\(\) = owner_id\)/i);
  assert.match(schema, /create policy "Users create own generation jobs"[\s\S]*?with check \(auth\.uid\(\) = owner_id\)/i);
  assert.match(schema, /create trigger generation_jobs_owner_project_guard[\s\S]*?execute function public\.ensure_generation_job_project_owner\(\)/i);
  assert.match(schema, /where p\.id = new\.project_id and p\.owner_id = new\.owner_id/i);
});

test('Supabase trigger functions use valid dollar quoting and a hardened search path', async () => {
  const schema = await readFile(path.join(ROOT, 'server/supabase-schema.sql'), 'utf8');
  for (const name of ['ensure_generation_job_project_owner', 'handle_new_user']) {
    const start = schema.toLowerCase().indexOf('create or replace function public.' + name + '(');
    const end = start < 0 ? -1 : schema.indexOf('$function$;', start);
    assert.ok(start >= 0 && end > start, name + ' must have a complete dollar-quoted definition');
    const definition = schema.slice(start, end);
    assert.match(definition, /security definer/i);
    assert.match(definition, /set search_path = ''/i);
  }
  assert.doesNotMatch(schema, /as \$(?:\r?\n|begin)/i);
  assert.match(schema, /revoke all on table public\.profiles, public\.projects, public\.generation_jobs from anon, authenticated, public;/i);
  assert.match(schema, /revoke usage on schema public from anon, public;/i);
  assert.match(schema, /grant usage on schema public to authenticated, service_role;/i);
  assert.match(schema, /grant select on table public\.profiles, public\.projects, public\.generation_jobs to service_role;/i);
  assert.match(schema, /revoke all on function public\.ensure_generation_job_project_owner\(\) from public, anon, authenticated;/i);
  assert.match(schema, /revoke all on function public\.handle_new_user\(\) from public, anon, authenticated;/i);
  assert.match(schema, /revoke all on function public\.set_updated_at\(\) from public, anon, authenticated;/i);
  assert.match(schema, /grant select on table public\.profiles to authenticated;/i);
  assert.match(schema, /grant select, insert, update, delete on table public\.projects to authenticated;/i);
  assert.match(schema, /grant select, insert on table public\.generation_jobs to authenticated;/i);
});


test('dashboard loads private projects and generation jobs and saves text-to-video requests through the authenticated API', async () => {
  const html = await readFile(path.join(ROOT, 'platform/index.html'), 'utf8');
  assert.match(html, /window\.udoksApi\('\/api\/projects'\)/);
  assert.match(html, /window\.udoksApi\('\/api\/jobs'\)/);
  assert.match(html, /id="job-list"/);
  assert.match(html, /id="tvQueue"/);
  assert.match(html, /window\.udoksApi\('\/api\/jobs',\{method:'POST',body:\{kind:'text-to-video'/);
  assert.match(html, /provider:'unconfigured'/);
  assert.match(html, /No video has started; a provider worker is not connected/);
});

async function createGuardHarness(options = {}) {
  const guardSource = await readFile(path.join(ROOT, 'platform/session-guard.js'), 'utf8');
  const redirects = [];
  const signOutCalls = [];
  const fetchCalls = [];
  const listeners = {};
  const authEvents = [];
  const dispatched = [];
  const classes = new Set();
  const location = {
    href: 'https://studio.example.test/platform/index.html?view=timeline#shot-2',
    pathname: '/platform/index.html',
    search: '?view=timeline',
    hash: '#shot-2',
    origin: 'https://studio.example.test',
    replace: value => redirects.push(value)
  };
  const sessionResponses = options.sessionResponses || [
    { data: { session: { access_token: 'test-access-token' } }, error: null }
  ];
  let sessionIndex = 0;
  const client = {
    auth: {
      getSession: async () => {
        const response = sessionResponses[Math.min(sessionIndex, sessionResponses.length - 1)];
        sessionIndex += 1;
        return response;
      },
      getUser: async () => options.userResult || { data: { user: { id: 'creator-1' } }, error: null },
      signOut: async settings => {
        signOutCalls.push(settings);
        if (options.signOutResults) {
          const index = Math.min(signOutCalls.length - 1, options.signOutResults.length - 1);
          return options.signOutResults[index];
        }
        return options.signOutResult || { error: null };
      },
      onAuthStateChange: callback => {
        authEvents.push(callback);
        return { data: { subscription: { unsubscribe() {} } } };
      }
    }
  };
  const config = Object.assign({
    supabaseUrl: 'https://project.example.test',
    supabaseAnonKey: 'public-anon-test',
    dataApiUrl: 'https://data.example.test',
    companionApiUrl: 'https://companion.example.test'
  }, options.config || {});
  let createClientCalls = 0;
  const window = {
    UDOKS_CONFIG: config,
    supabase: {
      createClient() {
        createClientCalls += 1;
        return client;
      }
    }
  };
  const document = {
    documentElement: {
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name)
      }
    },
    visibilityState: 'hidden',
    addEventListener: (name, callback) => { listeners[name] = callback; },
    dispatchEvent: event => { dispatched.push(event); }
  };
  const fetchImpl = options.fetch || (async (url, init) => {
    fetchCalls.push({ url, init });
    return { status: 200, ok: true, json: async () => ({ ok: true }) };
  });
  const context = {
    window,
    document,
    location,
    URL,
    URLSearchParams,
    Set,
    Promise,
    Error,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    fetch: fetchImpl
  };
  vm.runInNewContext(guardSource, context, { filename: 'platform/session-guard.js' });
  const ready = await window.udoksReady;
  return {
    window, document, location, ready, redirects, signOutCalls, fetchCalls,
    listeners, authEvents, dispatched, classes, createClientCalls
  };
}

test('session guard fails closed and redirects a visitor without a session to the public auth page', async () => {
  const harness = await createGuardHarness({
    sessionResponses: [{ data: { session: null }, error: null }]
  });
  assert.equal(harness.ready, false);
  assert.equal(harness.signOutCalls.length, 1);
  assert.equal(harness.signOutCalls[0].scope, 'local');
  assert.ok(harness.classes.has('udoks-auth-pending'));
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('redirect'), '/platform/index.html?view=timeline#shot-2');
  assert.equal(target.searchParams.get('reason'), 'session-required');
});

test('session guard rejects a stale token when Supabase cannot verify the user', async () => {
  const harness = await createGuardHarness({
    userResult: { data: { user: null }, error: { message: 'JWT expired' } }
  });
  assert.equal(harness.ready, false);
  assert.equal(harness.signOutCalls[0].scope, 'local');
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'session-expired');
});

test('session guard refuses to initialize when public Supabase configuration is missing', async () => {
  const harness = await createGuardHarness({ config: { supabaseUrl: '', supabaseAnonKey: '' } });
  assert.equal(harness.ready, false);
  assert.equal(harness.createClientCalls, 0);
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'auth-not-configured');
});

test('authenticated API calls carry the user token and reject unconfigured origins', async () => {
  const harness = await createGuardHarness();
  assert.equal(harness.ready, true);
  assert.equal(harness.classes.has('udoks-auth-pending'), false);
  assert.equal(harness.dispatched[0].type, 'udoks:ready');
  const result = await harness.window.udoksApi('/api/projects');
  assert.equal(result.ok, true);
  assert.equal(harness.fetchCalls.length, 1);
  assert.equal(harness.fetchCalls[0].url, 'https://data.example.test/api/projects');
  assert.equal(harness.fetchCalls[0].init.headers.Authorization, 'Bearer test-access-token');
  await assert.rejects(
    () => harness.window.udoksAuthenticatedFetch('https://attacker.example/collect'),
    /blocked an API request/
  );
  assert.equal(harness.fetchCalls.length, 1);
});

test('an expired session is cleared and redirected when the API returns 401', async () => {
  const harness = await createGuardHarness({
    fetch: async () => ({ status: 401, ok: false, json: async () => ({ error: 'Unauthorized' }) })
  });
  await assert.rejects(() => harness.window.udoksApi('/api/projects'), /session expired/i);
  assert.equal(harness.signOutCalls.length, 1);
  assert.equal(harness.signOutCalls[0].scope, 'local');
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'session-expired');
});

test('explicit sign-out returns the creator to the public auth page', async () => {
  const harness = await createGuardHarness();
  await harness.window.udoksSignOut();
  assert.equal(harness.signOutCalls.length, 1);
  assert.equal(harness.signOutCalls[0], undefined);
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.search, '');
});

test('global sign-out failure falls back to local sign-out and still returns to auth', async () => {
  const harness = await createGuardHarness({ signOutResults: [
    { error: new Error('network unavailable') },
    { error: null }
  ] });
  await harness.window.udoksSignOut();
  assert.equal(harness.signOutCalls.length, 2);
  assert.equal(harness.signOutCalls[0], undefined);
  assert.equal(harness.signOutCalls[1].scope, 'local');
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'signout-local-only');
});

test('visibility revalidation failure fails closed and returns to auth', async () => {
  const harness = await createGuardHarness();
  harness.document.visibilityState = 'visible';
  harness.window.udoksAuth.auth.getSession = async () => { throw new Error('storage unavailable'); };
  await harness.listeners.visibilitychange();
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'session-expired');
});

test('failed global and local sign-out still exits the private studio route', async () => {
  const harness = await createGuardHarness({ signOutResults: [
    { error: new Error('network unavailable') },
    { error: new Error('local storage unavailable') }
  ] });
  await harness.window.udoksSignOut();
  assert.equal(harness.signOutCalls.length, 2);
  const target = new URL(harness.redirects[0]);
  assert.equal(target.pathname, '/platform/auth.html');
  assert.equal(target.searchParams.get('reason'), 'signout-incomplete');
});
