import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { findCleaningAwards } from './lead-awards.mjs';
import { DiscoveryError, discoverBusinesses } from './lead-discovery.mjs';
import { estimate, services } from './public/pricing.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const publicDirectory = join(import.meta.dirname, 'public');
const viewsDirectory = join(import.meta.dirname, 'views');
const databasePath = process.env.EVERWORK_DB || join(import.meta.dirname, 'data', 'everwork.sqlite');
const bodyLimit = 16 * 1024;

if (databasePath !== ':memory:') {
  mkdirSync(dirname(resolve(databasePath)), { recursive: true, mode: 0o700 });
}
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS requests (
    reference TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    company TEXT NOT NULL,
    city TEXT NOT NULL,
    notes TEXT NOT NULL,
    items_json TEXT NOT NULL,
    estimate_cents INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    address TEXT NOT NULL,
    lat REAL,
    lon REAL,
    distance REAL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    website TEXT NOT NULL,
    source_url TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('saved', 'contacted', 'do-not-contact')),
    evidence_json TEXT,
    updated_at TEXT NOT NULL
  ) STRICT;
`);
const insertRequest = database.prepare(`
  INSERT INTO requests
    (reference, created_at, name, email, company, city, notes, items_json, estimate_cents)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(reference) DO NOTHING
`);
const findRequest = database.prepare('SELECT estimate_cents FROM requests WHERE reference = ?');
const selectRequests = database.prepare('SELECT * FROM requests ORDER BY created_at DESC, reference');
const leadColumns = 'id, name, category, address, lat, lon, distance, email, phone, website, source_url AS sourceUrl, status, evidence_json';
const selectLeads = database.prepare(`SELECT ${leadColumns} FROM leads ORDER BY updated_at DESC, id`);
const findLead = database.prepare(`SELECT ${leadColumns} FROM leads WHERE id = ?`);
const insertLead = database.prepare(`
  INSERT INTO leads (id, name, category, address, lat, lon, distance, email, phone, website, source_url, status, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'saved', ?)
  ON CONFLICT(id) DO NOTHING
`);
const updateLead = database.prepare(`
  UPDATE leads SET status = COALESCE(?, status),
                   evidence_json = CASE WHEN ? = 1 THEN ? ELSE evidence_json END,
                   updated_at = ?
  WHERE id = ?
  RETURNING ${leadColumns}
`);
const leadStatuses = new Set(['saved', 'contacted', 'do-not-contact']);

const mediaTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function respondJson(response, status, data, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  const contentType = request.headers['content-type'] ?? '';
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new RequestError(415, 'Send the request as JSON.');
  }
  if (Number(request.headers['content-length']) > bodyLimit) {
    throw new RequestError(413, 'The request is too large.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) throw new RequestError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The request contains invalid JSON.');
  }
}

async function readOperatorJson(request) {
  const data = await readJson(request);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new RequestError(400, 'Provide the dashboard form details.');
  }
  return data;
}

function readField(data, key, label, limit, required = true) {
  const value = data[key] === undefined && !required ? '' : data[key];
  if (typeof value !== 'string') {
    throw new RequestError(400, `Enter a valid ${label}.`);
  }
  const normalized = value.trim();
  if (required && !normalized) {
    throw new RequestError(400, `Enter your ${label}.`);
  }
  if (normalized.length > limit) {
    throw new RequestError(400, `Keep the ${label} to ${limit} characters or fewer.`);
  }
  return normalized;
}

async function submitRequest(request, response) {
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    throw new RequestError(403, 'Submit requests from the EverWork quote builder.');
  }
  const data = await readJson(request);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new RequestError(400, 'Provide your contact information and selected services.');
  }
  const name = readField(data, 'name', 'name', 120);
  const email = readField(data, 'email', 'email address', 254);
  const company = readField(data, 'company', 'company name', 160);
  const city = readField(data, 'city', 'city', 120);
  const notes = readField(data, 'notes', 'notes', 2000, false);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  if (!Array.isArray(data.items) || data.items.length === 0 || data.items.length > services.length) {
    throw new RequestError(400, 'Select at least one service from the menu.');
  }

  let quote;
  try {
    quote = estimate(data.items);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new RequestError(400, error.message);
  }
  const requestId = data.requestId;
  if (requestId !== undefined &&
      (typeof requestId !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(requestId))) {
    throw new RequestError(400, 'Start a new service request and try again.');
  }
  const reference = `EW-${(requestId ?? randomUUID()).toUpperCase()}`;
  insertRequest.run(reference, new Date().toISOString(), name, email, company, city, notes, JSON.stringify(quote.lines), quote.total);
  respondJson(response, 201, { reference, total: findRequest.get(reference).estimate_cents });
}

function hash(value) {
  return createHash('sha256').update(value).digest();
}

const adminPassword = process.env.EVERWORK_ADMIN_PASSWORD;
const adminCredentials = adminPassword ? hash(`everwork:${adminPassword}`) : null;
const quoteUrl = toHttpUrl(process.env.EVERWORK_QUOTE_URL ?? '')?.href ?? '';

function authorizeAdmin(request, response) {
  if (!adminCredentials) throw new RequestError(404, 'This page is unavailable.');
  const authorization = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(request.headers.authorization ?? '');
  if (authorization && timingSafeEqual(hash(Buffer.from(authorization[1], 'base64')), adminCredentials)) {
    return true;
  }
  respondJson(response, 401, { error: 'Operator sign-in is required.' }, {
    'WWW-Authenticate': 'Basic realm="EverWork", charset="UTF-8"',
  });
  return false;
}

function toHttpUrl(value) {
  if (!/^https?:\/\//i.test(value.trim())) return null;
  const url = URL.parse(value);
  return url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url : null;
}

function readUrl(data, key, label, required = true) {
  const value = readField(data, key, label, 2048, required);
  if (!required && !value) return '';
  const url = toHttpUrl(value);
  if (!url) throw new RequestError(400, `Enter a valid HTTP or HTTPS address for the ${label}.`);
  return url.href;
}

function readNumber(data, key, label, min, max) {
  const value = data[key] ?? null;
  if (value === null) return null;
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RequestError(400, `Enter a valid ${label}.`);
  }
  return value;
}

function formatLead({ evidence_json, ...lead }) {
  return { ...lead, evidence: evidence_json === null ? null : JSON.parse(evidence_json) };
}

async function saveLead(request, response) {
  const data = await readOperatorJson(request);
  const id = readField(data, 'id', 'lead ID', 120);
  const name = readField(data, 'name', 'business name', 200);
  const category = readField(data, 'category', 'business category', 100);
  const address = readField(data, 'address', 'business address', 512, false);
  const lat = readNumber(data, 'lat', 'latitude', -90, 90);
  const lon = readNumber(data, 'lon', 'longitude', -180, 180);
  const distance = readNumber(data, 'distance', 'distance', 0, 13000);
  const email = readField(data, 'email', 'email address', 254, false);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  const phone = readField(data, 'phone', 'phone number', 80, false);
  const website = readUrl(data, 'website', 'business website', false);
  const sourceUrl = readUrl(data, 'sourceUrl', 'source link');
  const { changes } = insertLead.run(id, name, category, address, lat, lon, distance, email, phone, website, sourceUrl, new Date().toISOString());
  respondJson(response, changes ? 201 : 200, { lead: formatLead(findLead.get(id)) });
}

function parseEvidence(data) {
  if (data === null) return null;
  if (typeof data !== 'object' || Array.isArray(data)) throw new RequestError(400, 'Enter the source and previous vendor.');
  const vendor = readField(data, 'vendor', 'previous vendor name', 200);
  const amount = readNumber(data, 'amount', 'documented price', 0, 1_000_000_000);
  const sourceUrl = readUrl(data, 'sourceUrl', 'source link');
  return JSON.stringify({ vendor, amount, sourceUrl });
}

async function patchLead(request, response) {
  const data = await readOperatorJson(request);
  const id = readField(data, 'id', 'lead ID', 120);
  const hasEvidence = Object.hasOwn(data, 'evidence');
  const status = Object.hasOwn(data, 'status') ? readField(data, 'status', 'lead status', 20) : null;
  if (status ? !leadStatuses.has(status) : !hasEvidence) {
    throw new RequestError(400, 'Choose a valid lead status or update the documented vendor.');
  }
  const evidence = hasEvidence ? parseEvidence(data.evidence) : null;
  const lead = updateLead.get(status, Number(hasEvidence), evidence, new Date().toISOString(), id);
  if (!lead) throw new RequestError(404, 'This business has not been saved.');
  respondJson(response, 200, { lead: formatLead(lead) });
}

async function searchLeads(request, response) {
  const { location, radius, category } = await readOperatorJson(request);
  try {
    respondJson(response, 200, await discoverBusinesses({ location, radius, category }));
  } catch (error) {
    if (!(error instanceof DiscoveryError)) throw error;
    throw new RequestError(error.status, error.message);
  }
}

async function searchAwards(url, response) {
  const city = readField({ city: url.searchParams.get('city') }, 'city', 'city', 80);
  try {
    const awards = await findCleaningAwards({ city });
    respondJson(response, 200, { awards });
  } catch (error) {
    if (error instanceof TypeError) throw new RequestError(400, error.message);
    throw new RequestError(502, 'The public award search is unavailable. Try again in a moment.');
  }
}

function csvCell(value) {
  const text = String(value);
  // Keep user-entered contact details and notes from being evaluated as spreadsheet formulas.
  const escaped = /^[\s\uFEFF]*[=+@-]/.test(text) ? `'${text}` : text;
  return `"${escaped.replaceAll('"', '""')}"`;
}

function exportRequests(response) {
  const rows = [
    ['Reference', 'Received at (UTC)', 'Name', 'Email', 'Company', 'City', 'Notes', 'Services', 'Estimate (USD)'],
  ];
  for (const row of selectRequests.iterate()) {
    rows.push([
      row.reference, row.created_at, row.name, row.email, row.company,
      row.city, row.notes, row.items_json, (row.estimate_cents / 100).toFixed(2),
    ]);
  }
  response.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="everwork-requests.csv"',
    'Cache-Control': 'no-store',
  });
  response.end(`${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
}

async function serveFile(request, response, path, cacheControl = 'no-cache', directory = publicDirectory) {
  const file = path === '/' ? '/index.html' : path;
  const assetPath = /^\/(?:assets\/(?:[\w-]+\/)*)?[\w-][\w.-]*$/.test(file);
  const mediaType = assetPath && mediaTypes.get(extname(file));
  if (!mediaType) throw new RequestError(404, 'This page is unavailable.');

  let content;
  try {
    content = await readFile(join(directory, file.slice(1)));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      throw new RequestError(404, 'This page is unavailable.');
    }
    throw error;
  }
  response.writeHead(200, {
    'Content-Type': mediaType,
    'Content-Length': content.length,
    'Cache-Control': cacheControl,
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

function useMethod(request, response, ...methods) {
  if (methods.includes(request.method)) return true;
  respondJson(response, 405, { error: 'This method is unavailable.' }, { Allow: methods.join(', ') });
  return false;
}

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(request.url, 'http://localhost');
    const { pathname } = url;
    if (pathname === '/api/catalog') {
      if (useMethod(request, response, 'GET')) respondJson(response, 200, { services });
      return;
    }
    if (pathname === '/api/requests') {
      if (useMethod(request, response, 'POST')) await submitRequest(request, response);
      return;
    }
    if (pathname.toLowerCase() === '/operator' || pathname.toLowerCase() === '/operator.html') {
      if (authorizeAdmin(request, response) && useMethod(request, response, 'GET', 'HEAD')) {
        await serveFile(request, response, '/operator.html', 'private, no-store', viewsDirectory);
      }
      return;
    }
    if (pathname.startsWith('/api/admin/')) {
      if (!authorizeAdmin(request, response)) return;
      if (request.headers['sec-fetch-site'] === 'cross-site') {
        throw new RequestError(403, 'Open this from the EverWork operator dashboard.');
      }
      if (pathname === '/api/admin/requests.csv') {
        if (useMethod(request, response, 'GET')) exportRequests(response);
        return;
      }
      if (pathname === '/api/admin/leads') {
        if (!useMethod(request, response, 'GET', 'POST', 'PATCH')) return;
        if (request.method === 'GET') respondJson(response, 200, { leads: selectLeads.all().map(formatLead), quoteUrl });
        if (request.method === 'POST') await saveLead(request, response);
        if (request.method === 'PATCH') await patchLead(request, response);
        return;
      }
      if (pathname === '/api/admin/leads/search') {
        if (useMethod(request, response, 'POST')) await searchLeads(request, response);
        return;
      }
      if (pathname === '/api/admin/awards') {
        if (useMethod(request, response, 'GET')) await searchAwards(url, response);
        return;
      }
      throw new RequestError(404, 'This page is unavailable.');
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      await serveFile(request, response, pathname);
      return;
    }
    throw new RequestError(404, 'This page is unavailable.');
  } catch (error) {
    if (error instanceof RequestError) {
      const headers = error.status === 413 ? { Connection: 'close' } : {};
      respondJson(response, error.status, { error: error.message }, headers);
      return;
    }
    console.error('EverWork request failed:', error);
    respondJson(response, 500, { error: 'EverWork could not process your request. Please try again.' });
  }
});

server.listen(port, host, () => {
  console.log(`EverWork is listening on http://${host}:${server.address().port}`);
});
