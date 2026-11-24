import { capacityAddress, capacityTravelHeaders } from '../_shared/capacity-travel.ts';
import { readJsonWithLimit } from '../_shared/read-json.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store'
};
const json = (body: unknown, status = 200) => Response.json(body, { headers: cors, status });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ message: 'Metoden stöds inte.' }, 405);

  let input: Record<string, unknown>;
  try { input = await readJsonWithLimit(req, 12_000); }
  catch { return json({ message: 'Ogiltig sökning.' }, 400); }
  const { p_groups, p_address, p_scope, p_mode, p_from, p_to, p_inquiry_token, postalCode, transportType } = input || {};
  const day = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value + 'T00:00:00Z') : NaN;
  const from = day(p_from), to = day(p_to);
  if (typeof p_from !== 'string' || typeof p_to !== 'string' || !Number.isFinite(to - from) ||
      to < from || to - from > 61 * 86400000 || !Array.isArray(p_groups) || p_groups.length > 20 ||
      typeof p_scope !== 'string' || typeof p_address !== 'string' || p_address.length > 300 ||
      !['block', 'day', 'two_days'].includes(String(p_mode))) {
    return json({ message: 'Ogiltig sökning.' }, 400);
  }

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const headers = { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json' };
  const rpc = (name: string, body: unknown, extra = {}) => fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body)
  });
  try {
    const args = { p_groups, p_address: p_address.trim(), p_scope, p_mode, p_from, p_to, p_inquiry_token: p_inquiry_token ?? null };
    const original = await rpc('capacity_availability', args);
    if (!original.ok) return json({ message: 'Lediga tider kunde inte hämtas.' }, 400);
    const result = await original.json();
    const key = Deno.env.get('BOOKING_GEOAPIFY_API_KEY');
    const candidate = capacityAddress(p_address, postalCode, transportType);
    if (!key || !candidate || p_mode !== 'block' || !result.enabled || result.missing?.length) return json(result);

    const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') ||
      req.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown').trim().slice(0, 80);
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serviceKey + ':routes:' + ip));
    const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    const quota = await rpc('consume_booking_rate_limit', { p_key_hash: hash, p_max_attempts: 20, p_window_seconds: 3600 });
    if (!quota.ok || await quota.json() !== true) return json(result);

    const travel = await capacityTravelHeaders({ url, headers, key, candidate, from: p_from, to: p_to, signal: req.signal });
    if (!travel['x-berga-route-minutes'] || travel['x-berga-route-minutes'] === '{}') return json(result);
    const updated = await rpc('capacity_availability', args, travel);
    if (!updated.ok) return json(result);
    return json({ ...await updated.json(), routingProvider: 'geoapify' });
  } catch {
    return json({ message: 'Lediga tider kunde inte hämtas.' }, 503);
  }
});
