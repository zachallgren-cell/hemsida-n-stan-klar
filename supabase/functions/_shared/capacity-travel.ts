// Only the booking server creates this request-scoped route data.
export type VisitAddress = { address: string; postal_code: string; transport_type: string };
type BookedVisit = VisitAddress & { booking_date: string; booking_time: string };
type Route = [VisitAddress, VisitAddress];
type Point = { lat: number; lon: number };
export const GEOAPIFY_EU_ORIGIN = 'https://api-eu.geoapify.com';
const normalize = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

// Österåker lists Röllingbyskolan at 184 31. Geoapify's verified street-number
// result for the same building uses 184 36. Keep the booking's postal code.
const geoapifyPostalAliases: Readonly<Record<string, { postalCode: string; city: string }>> = {
  'hackstavägen 31|18431': { postalCode: '18436', city: 'åkersberga' }
};

export function capacityAddress(address: unknown, postal: unknown, transport: unknown): VisitAddress | null {
  const postalCode = typeof postal === 'string' ? postal.replace(/\s/g, '') : '';
  if (typeof address !== 'string' || address.trim().length < 5 || address.length > 300 || /[\u0000-\u001f]/.test(address) ||
      !/^1\d{4}$/.test(postalCode) || transport !== 'Fastland') return null;
  return { address: address.trim(), postal_code: postalCode, transport_type: 'Fastland' };
}

const endpoint = (visit: VisitAddress) => [visit.address.trim().toLowerCase(), visit.postal_code];
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
export const routeKey = async (from: VisitAddress, to: VisitAddress) =>
  hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(
    [...endpoint(from), ...endpoint(to)].join('\u001f')
  )));

export async function capacityTravelHeaders({
  url, headers, key, candidate, from, to, signal, fetcher = fetch
}: {
  url: string; headers: Record<string, string>; key?: string; candidate: VisitAddress | null;
  from: string; to: string; signal?: AbortSignal; fetcher?: typeof fetch;
}): Promise<Record<string, string>> {
  if (!key || !candidate) return {};
  const deadline = AbortSignal.timeout(5500);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const query = new URLSearchParams({
      select: 'address,postal_code,transport_type,booking_date,booking_time',
      booking_date: 'gte.' + from, and: '(booking_date.lte.' + to + ')',
      status: 'in.(pending,confirmed,awaiting_confirmation)', capacity_mode: 'eq.block',
      order: 'booking_date,booking_time', limit: '150'
    });
    const response = await fetcher(url + '/rest/v1/bookings?' + query, { headers, signal: requestSignal });
    if (!response.ok) return {};
    const rows: BookedVisit[] = await response.json();
    const routeCandidates = new Map<string, Route>();
    function add(a: VisitAddress, b: VisitAddress) {
      const origin = capacityAddress(a.address, a.postal_code, a.transport_type);
      const destination = capacityAddress(b.address, b.postal_code, b.transport_type);
      if (!origin || !destination) return;
      routeCandidates.set(JSON.stringify([endpoint(origin), endpoint(destination)]), [origin, destination]);
    }
    let previous: BookedVisit | undefined;
    for (const visit of rows) {
      add(visit, candidate);
      add(candidate, visit);
      if (previous?.booking_date === visit.booking_date) add(previous, visit);
      previous = visit;
    }
    // Reuse address lookups in both directions within this request only.
    const points = new Map<string, Promise<Point | null>>();
    const locate = (visit: VisitAddress) => {
      const id = JSON.stringify(endpoint(visit));
      let point = points.get(id);
      if (!point) {
        point = geocode(fetcher, key, visit, requestSignal).catch(() => null);
        points.set(id, point);
      }
      return point;
    };
    const minutes: Record<string, number> = {};
    const pairs = [...routeCandidates.values()].slice(0, 36);
    for (let i = 0; i < pairs.length && !requestSignal.aborted; i += 2) {
      await Promise.all(pairs.slice(i, i + 2).map(async ([origin, destination]) => {
        try {
          const sameAddress = JSON.stringify(endpoint(origin)) === JSON.stringify(endpoint(destination));
          let value: number | null = 0;
          if (!sameAddress) {
            const [a, b] = await Promise.all([locate(origin), locate(destination)]);
            value = a && b ? await drivingMinutes(fetcher, key, a, b, requestSignal) : null;
          }
          if (value !== null) minutes[await routeKey(origin, destination)] = value;
        } catch { /* Missing routes leave affected times unavailable. */ }
      }));
    }
    return {
      'x-berga-route-postal': candidate.postal_code,
      'x-berga-route-minutes': JSON.stringify(minutes)
    };
  } catch {
    return {};
  }
}

async function geoapify(fetcher: typeof fetch, path: string, query: Record<string, string>, key: string, signal: AbortSignal) {
  const url = GEOAPIFY_EU_ORIGIN + path + '?' + new URLSearchParams({ ...query, apiKey: key });
  const response = await fetcher(url, { signal, redirect: 'error' });
  return response.ok ? await response.json() : null;
}

async function geocode(fetcher: typeof fetch, key: string, visit: VisitAddress, signal: AbortSignal): Promise<Point | null> {
  const address = normalize(visit.address.split(',')[0]);
  const result = await geoapify(fetcher, '/v1/geocode/search', {
    text: `${visit.address}, ${visit.postal_code}, Sverige`, filter: 'countrycode:se', format: 'json', limit: '5'
  }, key, signal);
  // Reject street/postcode centroids and other houses when only an approximate match is returned.
  const matches = (result?.results ?? []).filter((row: Record<string, unknown>) =>
    typeof row.street === 'string' && typeof row.housenumber === 'string' &&
    normalize(row.street + ' ' + row.housenumber) === address &&
    typeof row.postcode === 'string' &&
    row.country_code === 'se' &&
    typeof row.lat === 'number' && Number.isFinite(row.lat) &&
    typeof row.lon === 'number' && Number.isFinite(row.lon)
  );
  const postal = (row: { postcode: string }) => row.postcode.replace(/\s/g, '');
  const alias = geoapifyPostalAliases[`${address}|${visit.postal_code}`];
  const point = matches.find((row: { postcode: string }) => postal(row) === visit.postal_code)
    ?? (alias && matches.find((row: { postcode: string; city?: string }) =>
      postal(row) === alias.postalCode && typeof row.city === 'string' && normalize(row.city) === alias.city
    ));
  return point ? { lat: point.lat, lon: point.lon } : null;
}

async function drivingMinutes(fetcher: typeof fetch, key: string, from: Point, to: Point, signal: AbortSignal) {
  const result = await geoapify(fetcher, '/v1/routing', {
    waypoints: `${from.lat},${from.lon}|${to.lat},${to.lon}`, mode: 'drive', avoid: 'ferries'
  }, key, signal);
  const seconds = result?.features?.[0]?.properties?.time;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400) return null;
  return Math.ceil(seconds / 60);
}
