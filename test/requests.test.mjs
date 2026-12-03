import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { estimate } from '../public/pricing.mjs';

async function launchServer(t, database, { password = '', quoteUrl = '' } = {}) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      EVERWORK_DB: database,
      EVERWORK_ADMIN_PASSWORD: password,
      EVERWORK_QUOTE_URL: quoteUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = async () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  t.after(stop);

  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (data) => { diagnostics += data; });
  let startupTimeout;
  try {
    const url = await new Promise((resolve, reject) => {
      let output = '';
      child.stdout.setEncoding('utf8').on('data', (data) => {
        output += data;
        const match = /listening on (http:\/\/127\.0\.0\.1:\d+)\n/.exec(output);
        if (match) resolve(match[1]);
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Server exited with code ${code}. ${diagnostics}`)));
      startupTimeout = setTimeout(() => reject(new Error(`Server startup timed out. ${diagnostics}`)), 4000);
    });
    return { url, stop };
  } finally {
    clearTimeout(startupTimeout);
  }
}

test('valid requests are recalculated, persisted, and accessible only through operator export', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'everwork-test-'));
  const database = join(directory, 'test.sqlite');
  const request = {
    name: 'Test Operator',
    email: 'test@example.com',
    company: '=1+1',
    city: 'Long Beach',
    notes: 'Please use the "east" entrance.',
    requestId: randomUUID(),
    items: [{ id: 'floor-buffing', quantity: 1500, frequency: 'once' }],
    total: 1,
  };
  let server;

  try {
    server = await launchServer(t, database);
    const requestUrl = `${server.url}/api/requests`;
    const submit = (data, headers = {}) => fetch(requestUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    });
    const catalog = await fetch(`${server.url}/api/catalog`);
    assert.equal(catalog.status, 200);
    assert.ok((await catalog.json()).services.some(({ id }) => id === request.items[0].id));
    assert.equal((await fetch(`${server.url}/api/admin/requests.csv`)).status, 404);
    assert.equal((await submit({ ...request, email: 'invalid' })).status, 400);
    assert.equal((await submit({ ...request, items: [{ ...request.items[0], frequency: 'weekly' }] })).status, 400);
    assert.equal((await submit(request, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await submit({ notes: 'x'.repeat(17_000) })).status, 413);

    const response = await submit(request);
    assert.equal(response.status, 201);
    const { reference, total } = await response.json();
    assert.match(reference, /^EW-[A-F0-9-]+$/);
    assert.equal(total, estimate(request.items).total);
    const retried = await submit(request);
    assert.equal(retried.status, 201);
    assert.deepEqual(await retried.json(), { reference, total });
    assert.equal((await fetch(requestUrl)).status, 405);
    assert.equal((await fetch(`${server.url}/data/everwork.sqlite`)).status, 404);

    await server.stop();
    server = await launchServer(t, database, { password: 'example-password' });

    const exportUrl = `${server.url}/api/admin/requests.csv`;
    const auth = (password) => ({ Authorization: `Basic ${Buffer.from(`everwork:${password}`).toString('base64')}` });
    const unauthenticated = await fetch(exportUrl);
    assert.equal(unauthenticated.status, 401);
    assert.match(unauthenticated.headers.get('www-authenticate'), /^Basic /);
    assert.equal((await fetch(exportUrl, { headers: auth('wrong-password') })).status, 401);

    const csvResponse = await fetch(exportUrl, { headers: auth('example-password') });
    assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get('content-type'), /^text\/csv/);
    const csv = await csvResponse.text();
    assert.equal(csv.trimEnd().split('\r\n').length, 2);
    assert.ok(csv.includes(reference));
    assert.ok(csv.includes(`"'=1+1"`));
    assert.ok(csv.includes('"Please use the ""east"" entrance."'));
    assert.ok(csv.includes(`"${(total / 100).toFixed(2)}"`));
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('operator routes require sign-in and keep saved lead stages and evidence across restarts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'everwork-leads-test-'));
  const database = join(directory, 'test.sqlite');
  const lead = {
    id: 'osm:node:123',
    name: 'Example Dental',
    category: 'dental',
    address: 'Long Beach, CA',
    lat: 33.76,
    lon: -118.19,
    distance: 0.5,
    email: 'office@example.com',
    website: 'https://example.com/',
    sourceUrl: 'https://www.openstreetmap.org/node/123',
  };
  const evidence = { vendor: 'Example Cleaning', amount: 1200, sourceUrl: 'https://example.com/contract' };
  const options = { password: 'example-password', quoteUrl: 'https://everwork.example/quote' };
  const auth = { Authorization: `Basic ${Buffer.from(`everwork:${options.password}`).toString('base64')}` };
  let server;

  try {
    server = await launchServer(t, database, options);
    const operator = (path, init) => fetch(`${server.url}${path}`, init);
    const list = () => operator('/api/admin/leads', { headers: auth });
    const write = (method, payload) => operator('/api/admin/leads', {
      method,
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    for (const path of ['/operator', '/operator.html', '/OPERATOR.html', '/api/admin/leads', '/api/admin/awards', '/api/admin/leads/search']) {
      const response = await operator(path);
      assert.equal(response.status, 401, path);
      assert.match(response.headers.get('www-authenticate'), /^Basic /);
    }
    const dashboard = await operator('/operator', { headers: auth });
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get('content-type'), /^text\/html/);
    assert.match(dashboard.headers.get('cache-control'), /no-store/);
    assert.equal((await operator('/api/admin/leads', { headers: { ...auth, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await operator('/api/admin/awards?city=%40', { headers: auth })).status, 400);
    const invalidSearch = await operator('/api/admin/leads/search', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: 'Long Beach, CA', radius: 51, category: 'office' }),
    });
    assert.equal(invalidSearch.status, 400);
    const initial = await list();
    assert.deepEqual(await initial.json(), { leads: [], quoteUrl: options.quoteUrl });
    assert.equal((await write('POST', { ...lead, website: 'file:///tmp/contact' })).status, 400);
    const saved = await write('POST', { ...lead, status: 'contacted', evidence });
    assert.equal(saved.status, 201);
    assert.deepEqual(await saved.json(), { lead: { ...lead, phone: '', status: 'saved', evidence: null } });
    assert.equal((await write('PATCH', { id: lead.id, status: 'unknown' })).status, 400);
    assert.equal((await write('PATCH', { id: lead.id, evidence: { ...evidence, amount: -1 } })).status, 400);
    const updated = await write('PATCH', { id: lead.id, status: 'do-not-contact', evidence });
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), { lead: { ...lead, phone: '', status: 'do-not-contact', evidence } });
    assert.equal((await write('POST', lead)).status, 200);

    await server.stop();
    server = await launchServer(t, database, { ...options, quoteUrl: 'file:///tmp/quote' });
    const persisted = await list();
    assert.deepEqual(await persisted.json(), {
      leads: [{ ...lead, phone: '', status: 'do-not-contact', evidence }],
      quoteUrl: '',
    });
    const cleared = await write('PATCH', { id: lead.id, evidence: null });
    assert.deepEqual(await cleared.json(), { lead: { ...lead, phone: '', status: 'do-not-contact', evidence: null } });
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
