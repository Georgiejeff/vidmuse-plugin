import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TOKENS = new Map([
  ['token-a', { id: USER_A, email: 'a@example.test' }],
  ['token-b', { id: USER_B, email: 'b@example.test' }]
]);

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(value === undefined ? '' : JSON.stringify(value));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk.toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error('UDOK data API exited before becoming ready.');
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('UDOK data API did not become ready.');
}

test('UDOK data API enforces authenticated per-user project and job access', async t => {
  const projects = [];
  const jobs = [];
  let nextId = 1;

  const supabaseMock = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://supabase.mock');
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const user = TOKENS.get(token);

    if (url.pathname === '/auth/v1/user') {
      return user ? send(res, 200, user) : send(res, 401, { message: 'Invalid token' });
    }
    if (!url.pathname.startsWith('/rest/v1/')) return send(res, 404, { message: 'Not found' });
    if (req.headers.apikey !== 'public-anon-test' || !user) return send(res, 401, { message: 'RLS auth required' });

    const ownerFilter = (url.searchParams.get('owner_id') || '').replace(/^eq\./, '');
    const idFilter = (url.searchParams.get('id') || '').replace(/^eq\./, '');

    if (url.pathname === '/rest/v1/projects' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.owner_id !== user.id) return send(res, 403, { message: 'RLS owner check failed' });
      const row = { id: 'cccccccc-cccc-4ccc-8ccc-' + String(nextId++).padStart(12, '0'), ...body, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      projects.push(row);
      return send(res, 201, [row]);
    }
    if (url.pathname === '/rest/v1/projects' && req.method === 'GET') {
      const rows = projects.filter(row =>
        row.owner_id === user.id &&
        (!ownerFilter || ownerFilter === user.id) &&
        (!idFilter || row.id === idFilter)
      );
      return send(res, 200, rows);
    }
    if (url.pathname === '/rest/v1/projects' && req.method === 'PATCH') {
      const body = await readJson(req);
      const row = projects.find(item => item.owner_id === user.id && item.id === idFilter && (!ownerFilter || ownerFilter === user.id));
      if (!row) return send(res, 200, []);
      Object.assign(row, body, { updated_at: new Date().toISOString() });
      return send(res, 200, [row]);
    }
    if (url.pathname === '/rest/v1/projects' && req.method === 'DELETE') {
      const index = projects.findIndex(item => item.owner_id === user.id && item.id === idFilter && (!ownerFilter || ownerFilter === user.id));
      if (index >= 0) projects.splice(index, 1);
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/rest/v1/generation_jobs' && req.method === 'GET') {
      return send(res, 200, jobs.filter(row => row.owner_id === user.id && (!ownerFilter || ownerFilter === user.id)));
    }
    if (url.pathname === '/rest/v1/generation_jobs' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.owner_id !== user.id) return send(res, 403, { message: 'RLS owner check failed' });
      if (body.project_id && !projects.some(row => row.id === body.project_id && row.owner_id === user.id)) {
        return send(res, 409, { message: 'Project owner mismatch' });
      }
      const row = { id: 'job-' + nextId++, ...body, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      jobs.push(row);
      return send(res, 201, [row]);
    }
    return send(res, 404, { message: 'Not found' });
  });

  const supabasePort = await listen(supabaseMock);
  const apiProbe = http.createServer();
  const apiPort = await listen(apiProbe);
  await new Promise(resolve => apiProbe.close(resolve));

  const api = spawn(process.execPath, [path.join(ROOT, 'server/udok-data-api.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(apiPort),
      SUPABASE_URL: 'http://127.0.0.1:' + supabasePort,
      SUPABASE_ANON_KEY: 'public-anon-test',
      SUPABASE_SERVICE_ROLE_KEY: '',
      FRONTEND_ORIGIN: 'http://127.0.0.1:3000'
    },
    stdio: 'ignore'
  });
  const base = 'http://127.0.0.1:' + apiPort;

  t.after(async () => {
    if (api.exitCode === null) {
      api.kill('SIGTERM');
      await new Promise(resolve => api.once('exit', resolve));
    }
    await new Promise(resolve => supabaseMock.close(resolve));
  });

  await waitFor(base + '/api/health', api);

  const request = (route, token, options = {}) => fetch(base + route, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(options.headers || {})
    }
  });

  await t.test('rejects missing and invalid bearer tokens', async () => {
    assert.equal((await request('/api/projects')).status, 401);
    assert.equal((await request('/api/projects', 'not-a-token')).status, 401);
  });

  await t.test('rejects non-object JSON instead of returning a server error', async () => {
    const response = await request('/api/projects', 'token-a', {
      method: 'POST',
      body: 'null'
    });
    assert.equal(response.status, 400);
  });

  let projectId;
  await t.test('forces project ownership to the authenticated user and isolates reads', async () => {
    const created = await request('/api/projects', 'token-a', {
      method: 'POST',
      body: JSON.stringify({ title: 'UDOKS private brief', owner_id: USER_B })
    });
    assert.equal(created.status, 201);
    const result = await created.json();
    projectId = result.project.id;
    assert.equal(projects[0].owner_id, USER_A);

    const own = await request('/api/projects', 'token-a');
    const other = await request('/api/projects', 'token-b');
    assert.equal((await own.json()).projects.length, 1);
    assert.equal((await other.json()).projects.length, 0);
  });

  await t.test('prevents another account from patching a project', async () => {
    const response = await request('/api/projects/' + projectId, 'token-b', {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Hijacked project' })
    });
    assert.equal(response.status, 404);
    assert.equal(projects[0].title, 'UDOKS private brief');
  });

  await t.test('rejects cross-account generation-job project links', async () => {
    const response = await request('/api/jobs', 'token-b', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'text-to-video',
        prompt: 'A cinematic UDOKS test shot',
        project_id: projectId
      })
    });
    assert.equal(response.status, 404);
    assert.equal(jobs.length, 0);
  });

  await t.test('stores and lists generation jobs only for their owner', async () => {
    const created = await request('/api/jobs', 'token-a', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'text-to-video',
        prompt: 'A cinematic UDOKS test shot',
        project_id: projectId
      })
    });
    assert.equal(created.status, 201);
    const own = await request('/api/jobs', 'token-a');
    const other = await request('/api/jobs', 'token-b');
    assert.equal((await own.json()).jobs.length, 1);
    assert.equal((await other.json()).jobs.length, 0);
  });
});
