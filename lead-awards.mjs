const searchUrl = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
const awardUrl = 'https://www.usaspending.gov/award/';
const resultLimit = 6;
const cacheLifetime = 10 * 60 * 1000;
const cacheLimit = 50;
const searches = new Map();

// Three-digit Census county codes within California for the service region.
// https://tigerweb.geo.census.gov/tigerwebmain/TIGERweb_tabblock_census2020_ca.html
const counties = new Map([
  ['imperial county', '025'],
  ['kern county', '029'],
  ['los angeles county', '037'],
  ['orange county', '059'],
  ['riverside county', '065'],
  ['san bernardino county', '071'],
  ['san diego county', '073'],
  ['san luis obispo county', '079'],
  ['santa barbara county', '083'],
  ['ventura county', '111'],
]);

function locationFilter(city, state) {
  if (typeof state !== 'string' || state.trim().toUpperCase() !== 'CA') {
    throw new TypeError('Choose a location in California.');
  }
  if (typeof city !== 'string' || city.length > 100) {
    throw new TypeError('Enter a California city or Southern California county.');
  }
  const name = city.trim().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]{0,79}$/u.test(name)) {
    throw new TypeError('Enter a California city or Southern California county.');
  }

  const target = { country: 'USA', state: 'CA' };
  if (/\bcounty$/i.test(name)) {
    const county = counties.get(name.toLowerCase());
    if (!county) {
      throw new TypeError('Enter a Southern California county or search by city.');
    }
    return { ...target, county };
  }
  return { ...target, city: name.toUpperCase() };
}

function textField(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function fromAward(record, filter) {
  const id = record?.generated_internal_id;
  const amount = record?.['Award Amount'];
  const place = record?.['Primary Place of Performance'];
  const city = textField(place?.city_name);
  const county = textField(place?.county_name);
  const date = record?.['Start Date'];
  if (
    typeof id !== 'string' || !/^CONT_AWD_[A-Za-z0-9_-]{1,150}$/.test(id) ||
    !Number.isFinite(amount) || amount <= 0 ||
    place?.state_code !== filter.state || place?.location_country_code !== filter.country ||
    (filter.city && city.toUpperCase() !== filter.city) ||
    (filter.county && place.county_code !== filter.county) ||
    typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
  ) {
    return null;
  }

  const title = textField(record.Description);
  const awardId = textField(record['Award ID']);
  const locality = city || (county && `${county} County`);
  return {
    id,
    title: title || (awardId ? `Janitorial services award ${awardId}` : 'Janitorial services award'),
    vendor: textField(record['Recipient Name']) || 'Recipient unavailable',
    location: locality ? `${locality}, CA` : 'California',
    amount,
    date,
    sourceUrl: new URL(id, awardUrl).href,
  };
}

async function fetchAwards(filter) {
  const end = new Date();
  const start = new Date(end);
  start.setUTCFullYear(start.getUTCFullYear() - 3);
  const response = await fetch(searchUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      filters: {
        award_type_codes: ['A', 'B', 'C', 'D'],
        place_of_performance_locations: [filter],
        time_period: [{ start_date: start.toISOString().slice(0, 10), end_date: end.toISOString().slice(0, 10) }],
        naics_codes: { require: ['561720'] },
        award_amounts: [{ lower_bound: 1 }],
      },
      fields: [
        'Award ID', 'Award Amount', 'Recipient Name', 'Primary Place of Performance',
        'Description', 'Start Date', 'generated_internal_id',
      ],
      page: 1,
      limit: resultLimit,
      sort: 'Start Date',
      order: 'desc',
      spending_level: 'awards',
    }),
    signal: AbortSignal.timeout(8000),
  }).catch((error) => {
    throw new Error('Could not reach USAspending.', { cause: error });
  });
  if (!response.ok) {
    throw new Error(`USAspending search returned HTTP ${response.status}.`);
  }

  const payload = await response.json().catch((error) => {
    throw new Error('USAspending returned unreadable award data.', { cause: error });
  });
  const results = payload?.results;
  if (!Array.isArray(results)) {
    throw new Error('USAspending did not return award records.');
  }
  return results.slice(0, resultLimit).map((record) => fromAward(record, filter)).filter(Boolean);
}

/**
 * Recent public janitorial contracts by place of performance. Amounts are
 * current federal award obligations in USD. Dates are performance start dates.
 * https://api.usaspending.gov/docs/endpoints
 */
export async function findCleaningAwards({ city, state = 'CA' } = {}) {
  const filter = locationFilter(city, state);
  const key = filter.county ? `county:${filter.county}` : `city:${filter.city}`;
  const existing = searches.get(key);
  if (existing?.expiresAt > Date.now()) {
    return existing.result;
  }

  if (searches.size >= cacheLimit && !existing) {
    searches.delete(searches.keys().next().value);
  }
  const entry = { expiresAt: Date.now() + cacheLifetime, result: fetchAwards(filter) };
  searches.set(key, entry);
  try {
    return await entry.result;
  } catch (error) {
    if (searches.get(key) === entry) {
      searches.delete(key);
    }
    throw error;
  }
}
