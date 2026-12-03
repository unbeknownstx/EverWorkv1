import { setTimeout as delay } from 'node:timers/promises';

const metersPerMile = 1609.344;
const maxLeads = 120;
const directoryRules = new Map([
  ['healthcare', [
    ['healthcare'], ['amenity', 'clinic|dentist|doctors|hospital|pharmacy|veterinary'],
  ]],
  ['education', [
    ['amenity', 'childcare|college|driving_school|kindergarten|language_school|library|music_school|school|training|university'],
  ]],
  ['hospitality', [
    ['tourism', 'guest_house|hostel|hotel|motel|resort'],
    ['amenity', 'bar|cafe|cinema|conference_centre|events_venue|fast_food|food_court|nightclub|pub|restaurant|theatre'],
  ]],
  ['retail', [['shop']]],
  ['industrial', [['industrial'], ['craft'], ['man_made', 'works'], ['building', 'industrial|warehouse']]],
  ['office', [['office']]],
]);
const inactiveTags = new Set(['closed', 'disused', 'no', 'vacant']);
const geocodeCache = new Map();
const resultsCache = new Map();
let geocodeQueue = Promise.resolve();
let pendingGeocodes = 0;
let previousGeocodeAt = 0;

export class DiscoveryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function cached(cache, key, lifespan, load) {
  const existing = cache.get(key);
  if (existing?.expiresAt > Date.now()) return existing.result;

  cache.delete(key);
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  const result = load().catch((error) => {
    if (cache.get(key)?.result === result) cache.delete(key);
    throw error;
  });
  cache.set(key, { expiresAt: Date.now() + lifespan, result });
  return result;
}

async function fetchDirectory(provider, url, options, timeout) {
  let response;
  const signal = AbortSignal.timeout(timeout);
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        'Accept': 'application/json',
        'User-Agent': process.env.EVERWORK_DISCOVERY_USER_AGENT || 'EverWork/0.1 (https://github.com/unbeknownstx/EverWorkv1)',
      },
      signal,
    });
  } catch (error) {
    if (error.name === 'TimeoutError') {
      throw new DiscoveryError(504, `${provider} took too long to respond. Try again in a moment.`);
    }
    throw new DiscoveryError(503, `${provider} is temporarily unavailable. Try again in a moment.`);
  }

  if (response.status === 429 || response.status === 503) {
    throw new DiscoveryError(503, `${provider} is busy. Try again in a moment.`);
  }
  if (response.status === 504) {
    throw new DiscoveryError(504, `${provider} took too long to respond. Try a smaller radius or a single category.`);
  }
  if (!response.ok) {
    throw new DiscoveryError(502, `${provider} could not complete the lookup. Try again in a moment.`);
  }
  try {
    return await response.json();
  } catch {
    if (signal.aborted) {
      throw new DiscoveryError(504, `${provider} took too long to respond. Try a smaller radius or a single category.`);
    }
    throw new DiscoveryError(502, `${provider} returned an unreadable response. Try again in a moment.`);
  }
}

function geocode(location) {
  if (pendingGeocodes >= 5) {
    throw new DiscoveryError(429, 'Location searches are busy. Try again in a moment.');
  }
  pendingGeocodes += 1;
  const result = geocodeQueue.then(async () => {
    const wait = 1100 - (Date.now() - previousGeocodeAt);
    if (wait > 0) await delay(wait);

    const url = new URL(process.env.EVERWORK_NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      q: location,
      format: 'jsonv2',
      limit: '1',
      countrycodes: 'us',
      'accept-language': 'en',
    });
    previousGeocodeAt = Date.now();
    const places = await fetchDirectory('The location lookup', url, {}, 10_000);
    if (!Array.isArray(places)) {
      throw new DiscoveryError(502, 'The location lookup returned unusable data. Try again in a moment.');
    }
    if (places.length === 0) return null;

    const place = places[0];
    const lat = Number(place?.lat);
    const lon = Number(place?.lon);
    if (!place?.lat || !place?.lon || !validCoordinates(lat, lon)) {
      throw new DiscoveryError(502, 'The location lookup returned unusable data. Try again in a moment.');
    }
    return { lat, lon, label: cleanText(place.display_name, 240) || location };
  }).finally(() => {
    pendingGeocodes -= 1;
  });
  geocodeQueue = result.catch(() => {});
  return result;
}

function validCoordinates(lat, lon) {
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;
}

function distanceBetween(first, second) {
  const radians = Math.PI / 180;
  const latitudeDelta = (second.lat - first.lat) * radians;
  const longitudeDelta = (second.lon - first.lon) * radians;
  const chord = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(first.lat * radians) * Math.cos(second.lat * radians) * Math.sin(longitudeDelta / 2) ** 2;
  return (2 * 6371000 / metersPerMile) * Math.asin(Math.sqrt(Math.min(1, chord)));
}

function makeOverpassQuery(center, radius, categories) {
  const tagValues = new Map();
  for (const [, rules] of categories) {
    for (const [tag, values] of rules) {
      const previous = tagValues.get(tag);
      tagValues.set(tag, previous ? `${previous}|${values}` : values);
    }
  }
  const filters = [...tagValues].map(([tag, values]) => values ? `["${tag}"~"^(${values})$"]` : `["${tag}"]`);
  const sample = (point, miles, limit) => {
    const latitudeSpan = miles / 69;
    const longitudeSpan = latitudeSpan / Math.cos(point.lat * Math.PI / 180) * 1.02;
    const crossesDateline = point.lon - longitudeSpan < -180 || point.lon + longitudeSpan > 180;
    const bounds = [
      Math.max(-90, point.lat - latitudeSpan),
      crossesDateline ? -180 : point.lon - longitudeSpan,
      Math.min(90, point.lat + latitudeSpan),
      crossesDateline ? 180 : point.lon + longitudeSpan,
    ].map((value) => value.toFixed(6)).join(',');
    const clauses = filters.map((filter) => `nwr${filter}["name"](${bounds});`).join('');
    return `(${clauses});out center qt ${limit};`;
  };
  const header = '[out:json][timeout:24][maxsize:67108864];';
  if (radius <= 3) return header + sample(center, radius, 2000);

  // Sample the center and four outlying areas. A full metro-area scan can time out on public Overpass instances.
  const latitudeOffset = radius * 0.7 / 69;
  const longitudeOffset = latitudeOffset / Math.cos(center.lat * Math.PI / 180);
  const centers = [
    { lat: Math.min(90, center.lat + latitudeOffset), lon: center.lon },
    { lat: Math.max(-90, center.lat - latitudeOffset), lon: center.lon },
    { lat: center.lat, lon: (center.lon + longitudeOffset + 540) % 360 - 180 },
    { lat: center.lat, lon: (center.lon - longitudeOffset + 540) % 360 - 180 },
  ];
  return header + sample(center, 2, 1200) + centers.map((point) => sample(point, 0.75, 130)).join('');
}

function cleanText(value, max = 160) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function addressFor(tags) {
  const full = cleanText(tags['addr:full'], 240);
  if (full) return { address: full, streetAddress: full };

  const street = cleanText(tags['addr:street']);
  const number = cleanText(tags['addr:housenumber'], 25);
  const streetLine = [street && number, street].filter(Boolean).join(' ');
  const city = cleanText(tags['addr:city'] || tags['addr:town'] || tags['addr:village']);
  const stateAndZip = [cleanText(tags['addr:state'], 25), cleanText(tags['addr:postcode'], 15)].filter(Boolean).join(' ');
  return {
    address: [streetLine, city, stateAndZip].filter(Boolean).join(', '),
    streetAddress: street && number ? streetLine : '',
  };
}

function publicContact(tags, field, validator) {
  for (const key of [`contact:${field}`, field]) {
    if (typeof tags[key] !== 'string') continue;
    for (const item of tags[key].split(';')) {
      const value = validator(item.trim());
      if (value) return value;
    }
  }
  return '';
}

function businessEmail(value) {
  return /^[^\s@<>:,]+@[^\s@<>:,]+\.[^\s@<>:,]+$/.test(value) && value.length <= 254 ? value : '';
}

function businessPhone(value) {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 && /^[+\d .()#-]{7,26}(?:\s*(?:ext\.?|x)\s*\d{1,6})?$/i.test(value) ? value : '';
}

function businessWebsite(value) {
  if (value.length > 500 || /\s/.test(value)) return '';
  let candidate = value;
  if (!/^https?:\/\//i.test(candidate)) {
    if (!/^(?:[a-z\d-]+\.)+[a-z]{2,}(?:[:/?#]|$)/i.test(candidate)) return '';
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.hostname.includes('.')) {
      return url.href;
    }
  } catch {
    return '';
  }
  return '';
}

function buildLeads(elements, center, radius, categories) {
  const groups = new Map();
  const seenElements = new Set();
  for (const element of elements) {
    if (!['node', 'way', 'relation'].includes(element?.type) || !Number.isSafeInteger(element.id) || element.id <= 0) continue;
    const id = `osm:${element.type}:${element.id}`;
    if (seenElements.has(id)) continue;
    seenElements.add(id);

    const tags = element.tags || {};
    const name = cleanText(tags.name);
    const { lat, lon } = element.center || element;
    if (!name || !validCoordinates(lat, lon)) continue;
    const distance = distanceBetween(center, { lat, lon });
    if (distance > radius) continue;

    const category = categories.find(([, rules]) => rules.some(([key, values]) => {
      const value = tags[key];
      return typeof value === 'string' && value && !inactiveTags.has(value) && (!values || values.split('|').includes(value));
    }))?.[0];
    if (!category) continue;

    const { address, streetAddress } = addressFor(tags);
    const sourceUrl = `https://www.openstreetmap.org/${element.type}/${element.id}`;
    const lead = {
      id, name, category, address, lat, lon, distance,
      email: publicContact(tags, 'email', businessEmail),
      phone: publicContact(tags, 'phone', businessPhone),
      website: publicContact(tags, 'website', businessWebsite),
      sourceUrl,
    };
    const groupKey = `${category}:${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')}`;
    const group = groups.get(groupKey) ?? [];
    const duplicate = group.find((row) => {
      const sameAddress = streetAddress && row.streetAddress.toLowerCase() === streetAddress.toLowerCase();
      return distanceBetween(row.lead, lead) < (sameAddress ? 0.5 : 0.04);
    });
    if (!duplicate) {
      group.push({ lead, streetAddress });
      groups.set(groupKey, group);
    } else if (contactScore(lead, streetAddress) > contactScore(duplicate.lead, duplicate.streetAddress)) {
      duplicate.lead = lead;
      duplicate.streetAddress = streetAddress;
    }
  }

  const sorted = [...groups.values()].flatMap((group) => group.map(({ lead }) => lead))
    .sort((first, second) => first.distance - second.distance || first.name.localeCompare(second.name));
  const nearby = sorted.filter((lead) => lead.distance <= 3);
  const outlying = sorted.filter((lead) => lead.distance > 3);
  const reserved = Math.min(40, outlying.length);
  const closest = nearby.slice(0, maxLeads - reserved);
  return [...closest, ...outlying.slice(0, maxLeads - closest.length)]
    .map((lead) => ({ ...lead, distance: Number(lead.distance.toFixed(1)) }));
}

function contactScore(lead, streetAddress) {
  return Number(!!lead.email) + Number(!!lead.phone) + Number(!!lead.website) + Number(!!streetAddress);
}

export async function discoverBusinesses({ location, radius, category = 'all' } = {}) {
  if (typeof location !== 'string' || location.length > 120) {
    throw new DiscoveryError(400, 'Enter a city or ZIP code.');
  }
  const place = location.trim().replace(/\s+/g, ' ');
  if (!/^(?:[\p{L}][\p{L}\p{M} .,'’()\-]*(?: \d{5}(?:-\d{4})?)?|\d{5}(?:-\d{4})?)$/u.test(place)) {
    throw new DiscoveryError(400, 'Enter a US city or ZIP code.');
  }
  const miles = typeof radius === 'number' || typeof radius === 'string' ? Number(radius) : NaN;
  if (!Number.isFinite(miles) || miles < 1 || miles > 50) {
    throw new DiscoveryError(400, 'Enter a search radius between 1 and 50 miles.');
  }
  if (category !== 'all' && !directoryRules.has(category)) {
    throw new DiscoveryError(400, 'Choose a listed business category.');
  }

  const center = await cached(geocodeCache, place.toLowerCase(), 24 * 60 * 60_000, () => geocode(place));
  if (!center) throw new DiscoveryError(404, 'We could not find that location. Try a city and state or a ZIP code.');

  const categories = category === 'all' ? [...directoryRules] : [[category, directoryRules.get(category)]];
  const key = JSON.stringify([center.lat, center.lon, miles, category]);
  const leads = await cached(resultsCache, key, 15 * 60_000, async () => {
    const url = new URL(process.env.EVERWORK_OVERPASS_URL || 'https://overpass.openstreetmap.fr/api/interpreter');
    url.searchParams.set('data', makeOverpassQuery(center, miles, categories));
    const result = await fetchDirectory('The business directory', url, {}, 30_000);
    if (result?.remark || !Array.isArray(result?.elements)) {
      throw new DiscoveryError(502, 'The business directory could not finish the search. Try a smaller radius or one category.');
    }
    return buildLeads(result.elements, center, miles, categories);
  });
  return { center, leads };
}
