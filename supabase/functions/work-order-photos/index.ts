import {readJsonWithLimit, RequestBodyTooLargeError, InvalidJsonBodyError} from '../_shared/read-json.ts';
import {validatePhoto, PHOTO_LIMIT} from '../_shared/work-order-validation.ts';
const origin = 'https://bergafonsterputs.se';
const headers = {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Vary':'Origin'};
const json = (body: unknown,status=200) => new Response(JSON.stringify(body),{status,headers:{...headers,'Content-Type':'application/json'}});
Deno.serve(async(req: Request) => {
  if (req.headers.get('origin') && req.headers.get('origin') !== origin) return json({error:'Otillåtet ursprung.'},403);
  if (req.method === 'OPTIONS') return new Response('ok',{headers});
  if (req.method !== 'POST') return json({error:'Method not allowed'},405);
  try {
    const body = await readJsonWithLimit<Record<string,unknown>>(req,Math.ceil(PHOTO_LIMIT*4/3)+16384);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({error:'Ogiltig begäran.'},400);
    const bookingId = String(body.bookingId || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(bookingId)) return json({error:'Ogiltigt jobb.'},400);
    const url = Deno.env.get('SUPABASE_URL')!;
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const serviceHeaders = {apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'};
    let actor: string|null = null; let hash: string|null = null; let source = 'staff';
    if (body.token) {
      if (!/^[a-f0-9]{64}$/i.test(String(body.token))) return json({error:'Ogiltig kundlänk.'},403);
      hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(body.token))))).map(b=>b.toString(16).padStart(2,'0')).join('');
      const query = new URLSearchParams({select:'id',id:`eq.${bookingId}`,management_token_hash:`eq.${hash}`,management_token_expires_at:`gt.${new Date().toISOString()}`,status:'not.in.(cancelled,expired)'});
      const response = await fetch(`${url}/rest/v1/bookings?${query}`,{headers:serviceHeaders});
      if (!response.ok || !(await response.json()).length) return json({error:'Kundlänken är ogiltig eller har gått ut.'},403);
      source = 'customer';
      if (body.action !== 'upload') return json({error:'Otillåten åtgärd.'},403);
    } else {
      const authorization = req.headers.get('authorization') || '';
      const userResponse = await fetch(`${url}/auth/v1/user`,{headers:{apikey:key,Authorization:authorization}});
      if (!userResponse.ok) return json({error:'Logga in igen.'},401);
      actor = (await userResponse.json()).id;
      const access = await fetch(`${url}/rest/v1/rpc/work_order_get`,{method:'POST',headers:{...serviceHeaders,Authorization:authorization},body:JSON.stringify({p_booking_id:bookingId})});
      if (!access.ok) return json({error:'Du har inte tillgång till jobbet.'},403);
    }
    if (body.action === 'sign') {
      if (!/^[a-f0-9-]{36}$/i.test(String(body.photoId))) return json({error:'Ogiltig bild.'},400);
      const query = new URLSearchParams({select:'object_path',booking_id:`eq.${bookingId}`,id:`eq.${body.photoId}`});
      const meta = await fetch(`${url}/rest/v1/work_order_photos?${query}`,{headers:serviceHeaders});
      if (!meta.ok) throw new Error('Bilden kunde inte hämtas.');
      const photo = (await meta.json())[0];
      if (!photo) return json({error:'Bilden saknas.'},404);
      const signed = await fetch(`${url}/storage/v1/object/sign/work-order-photos/${photo.object_path}`,{method:'POST',headers:serviceHeaders,body:JSON.stringify({expiresIn:120})});
      if (!signed.ok) throw new Error('Bilden kunde inte öppnas.');
      const result = await signed.json();
      return json({url:`${url}/storage/v1${result.signedURL}`});
    }
    if (body.action !== 'upload') return json({error:'Ogiltig åtgärd.'},400);
    const rate = await fetch(`${url}/rest/v1/rpc/consume_booking_rate_limit`,{method:'POST',headers:serviceHeaders,body:JSON.stringify({p_key_hash:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('adm02-photos:'+ (hash || actor))))).map(b=>b.toString(16).padStart(2,'0')).join(''),p_max_attempts:40,p_window_seconds:3600})});
    if (!rate.ok || (await rate.json()) !== true) return json({error:'För många uppladdningar. Försök senare.'},429);
    const id = String(body.photoId || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return json({error:'Ogiltig uppladdning.'},400);
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(String(body.base64 || '')),c=>c.charCodeAt(0)); validatePhoto(bytes,String(body.mime)); }
    catch(e) {return json({error:(e as Error).message},400);}
    const path = `${bookingId}/${id}`;
    // Immutable UUID path: retries do not replace a previously committed image.
    const existing = await fetch(`${url}/rest/v1/work_order_photos?${new URLSearchParams({select:'id',id:`eq.${id}`,booking_id:`eq.${bookingId}`})}`,{headers:serviceHeaders});
    if (!existing.ok) throw new Error('Uppladdningen kunde inte kontrolleras.');
    if ((await existing.json()).length) return json({ok:true,id});
    const upload = await fetch(`${url}/storage/v1/object/work-order-photos/${path}`,{method:'POST',headers:{...serviceHeaders,'Content-Type':String(body.mime),'x-upsert':'false'},body:bytes});
    if (!upload.ok) {
      const failure=await upload.json().catch(()=>({}));
      if (upload.status !== 409 && String(failure.statusCode) !== '409') throw new Error('Bilden kunde inte laddas upp. Försök igen.');
    }
    const record = await fetch(`${url}/rest/v1/rpc/work_order_record_photo`,{method:'POST',headers:serviceHeaders,body:JSON.stringify({p_id:id,p_booking_id:bookingId,p_source:source,p_actor:actor,p_hash:hash,p_mime:body.mime,p_bytes:bytes.length})});
    if (!record.ok) {
      // Leave immutable object for a retry; never delete an object another retry committed.
      throw new Error('Bilden sparades inte på jobbet. Försök igen med samma bild.');
    }
    return json({ok:true,id});
  } catch(error) {
    const status = error instanceof RequestBodyTooLargeError ? 413 : error instanceof InvalidJsonBodyError ? 400 : 500;
    return json({error:status===413?'Bilden är för stor.': 'Uppladdningen kunde inte slutföras. Försök igen.'},status);
  }
});
