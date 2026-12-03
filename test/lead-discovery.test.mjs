import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverBusinesses } from '../lead-discovery.mjs';

test('validates a city or ZIP, supported radius, and known category', async () => {
  await assert.rejects(discoverBusinesses({ location: '123 Main St', radius: 10 }), { status: 400 });
  await assert.rejects(discoverBusinesses({ location: '91101', radius: 51 }), { status: 400 });
  await assert.rejects(discoverBusinesses({ location: 'Pasadena, CA', radius: 10, category: 'vacant' }), { status: 400 });
});

test('deduplicates nearby listings, filters by requested category and radius, and caches search results', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async (url) => {
    if (url.searchParams.has('q')) {
      assert.equal(url.searchParams.get('q'), 'Pasadena, CA');
      return Response.json([{ lat: '34.1478', lon: '-118.1445', display_name: 'Pasadena, California' }]);
    }
    assert.match(url.searchParams.get('data'), /\["office"\]\["name"\]/u);
    return Response.json({
      elements: [
        { type: 'node', id: 1, lat: 34.15, lon: -118.145, tags: { name: 'Copper Offices', office: 'company' } },
        {
          type: 'way', id: 2, center: { lat: 34.15, lon: -118.145 },
          tags: {
            name: 'Copper Offices', office: 'company', 'addr:housenumber': '120', 'addr:street': 'Colorado Boulevard',
            'contact:email': 'hello@copperoffices.com', 'contact:phone': '+1 (323) 555-0100',
            website: 'copperoffices.com', 'staff:email': 'personal@copperoffices.com',
          },
        },
        {
          type: 'node', id: 3, lat: 34.16, lon: -118.145,
          tags: { name: 'Other Offices', office: 'company', website: 'javascript:alert(1)', 'staff:email': 'personal@otheroffices.com' },
        },
        { type: 'node', id: 4, lat: 34.17, lon: -118.145, tags: { name: 'Corner Shop', shop: 'convenience' } },
        { type: 'node', id: 5, lat: 33.9, lon: -118.145, tags: { name: 'Faraway Offices', office: 'company' } },
      ],
    });
  });

  const input = { location: 'Pasadena, CA', radius: 2, category: 'office' };
  const [result, repeated] = await Promise.all([discoverBusinesses(input), discoverBusinesses(input)]);
  assert.deepEqual(result, repeated);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(result.center, { lat: 34.1478, lon: -118.1445, label: 'Pasadena, California' });
  assert.deepEqual(result.leads.map(({ id }) => id), ['osm:way:2', 'osm:node:3']);
  assert.deepEqual(result.leads[0], {
    id: 'osm:way:2', name: 'Copper Offices', category: 'office', address: '120 Colorado Boulevard',
    lat: 34.15, lon: -118.145, distance: 0.2, email: 'hello@copperoffices.com', phone: '+1 (323) 555-0100',
    website: 'https://copperoffices.com/', sourceUrl: 'https://www.openstreetmap.org/way/2',
  });
  assert.equal(result.leads[1].website, '');
  assert.equal(result.leads[1].email, '');
});

test('keeps a sample of outlying listings when a wide search reaches the result cap', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    if (url.searchParams.has('q')) {
      return Response.json([{ lat: '33.77', lon: '-118.19', display_name: 'Long Beach, California' }]);
    }
    assert.equal(url.searchParams.get('data').match(/out center qt/g).length, 5);
    const nearby = Array.from({ length: 130 }, (_, index) => ({
      type: 'node', id: index + 1, lat: 33.77, lon: -118.19,
      tags: { name: `Office ${index + 1}`, office: 'company' },
    }));
    return Response.json({
      elements: [
        ...nearby,
        { type: 'node', id: 131, lat: 34.27, lon: -118.19, tags: { name: 'Outlying Office', office: 'company' } },
        { type: 'node', id: 132, lat: 34.77, lon: -118.19, tags: { name: 'Outside Search Radius', office: 'company' } },
      ],
    });
  });

  const { leads } = await discoverBusinesses({ location: 'Long Beach, CA', radius: 50, category: 'office' });
  assert.equal(leads.length, 120);
  assert.equal(leads.at(-1).name, 'Outlying Office');
  assert.equal(leads.at(-1).distance, 34.5);
});
