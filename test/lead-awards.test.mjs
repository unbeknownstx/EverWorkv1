import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCleaningAwards } from '../lead-awards.mjs';

const fixture = {
  generated_internal_id: 'CONT_AWD_47PD5426F0287_4740_47PK0225D0005_4740',
  'Award ID': '47PD5426F0287',
  'Award Amount': 19568.43,
  'Recipient Name': 'EXCEPTIONAL CHILDRENS FOUNDATION',
  'Primary Place of Performance': {
    location_country_code: 'USA',
    state_code: 'CA',
    city_name: 'LOS ANGELES',
    county_code: '037',
  },
  Description: 'FY26 FBI ADVANCE JANITORIAL SERVICES',
  'Start Date': '2026-09-15',
};

test('finds federal janitorial contracts by city and preserves exact source amounts', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, 'https://api.usaspending.gov/api/v2/search/spending_by_award/');
    assert.equal(request.method, 'POST');
    assert.ok(request.signal instanceof AbortSignal);
    const body = JSON.parse(request.body);
    assert.deepEqual(body.filters.place_of_performance_locations, [{ country: 'USA', state: 'CA', city: 'LOS ANGELES' }]);
    assert.deepEqual(body.filters.naics_codes, { require: ['561720'] });
    assert.deepEqual(body.filters.award_type_codes, ['A', 'B', 'C', 'D']);
    assert.equal(body.limit, 6);
    return Response.json({
      results: [
        fixture,
        { ...fixture, 'Award Amount': null },
        { ...fixture, generated_internal_id: 'https://unrelated.example/' },
      ],
    });
  });

  const matches = await findCleaningAwards({ city: ' Los Angeles ' });
  assert.deepEqual(matches, [{
    id: fixture.generated_internal_id,
    title: fixture.Description,
    vendor: fixture['Recipient Name'],
    location: 'LOS ANGELES, CA',
    amount: 19568.43,
    date: '2026-09-15',
    sourceUrl: `https://www.usaspending.gov/award/${fixture.generated_internal_id}`,
  }]);
  assert.deepEqual(await findCleaningAwards({ city: 'LOS ANGELES', state: 'ca' }), matches);
  assert.equal(fetch.mock.callCount(), 1);
});

test('uses the county FIPS code only when the search explicitly names a county', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    const body = JSON.parse(request.body);
    assert.deepEqual(body.filters.place_of_performance_locations, [{ country: 'USA', state: 'CA', county: '037' }]);
    return Response.json({
      results: [fixture, {
        ...fixture,
        'Primary Place of Performance': { ...fixture['Primary Place of Performance'], county_code: '059' },
      }],
    });
  });
  assert.equal((await findCleaningAwards({ city: 'Los Angeles County' })).length, 1);
});

test('rejects unsupported places before requesting the provider', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('unexpected request');
  });
  await assert.rejects(findCleaningAwards({ city: '' }), TypeError);
  await assert.rejects(findCleaningAwards({ city: 'Los Angeles', state: 'OR' }), TypeError);
  await assert.rejects(findCleaningAwards({ city: 'Unknown County' }), TypeError);
  assert.equal(fetch.mock.callCount(), 0);
});

test('surfaces provider failure and allows a later retry', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(findCleaningAwards({ city: 'Long Beach' }), /HTTP 503/);
  fetch.mock.mockImplementation(async () => Response.json({ results: [] }));
  assert.deepEqual(await findCleaningAwards({ city: 'Long Beach' }), []);
  assert.equal(fetch.mock.callCount(), 2);
});

test('distinguishes transport and decoding errors from invalid user input', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(findCleaningAwards({ city: 'San Diego' }), {
    name: 'Error',
    message: 'Could not reach USAspending.',
  });
  fetch.mock.mockImplementation(async () => new Response('invalid JSON'));
  await assert.rejects(findCleaningAwards({ city: 'San Diego' }), {
    name: 'Error',
    message: 'USAspending returned unreadable award data.',
  });
});
