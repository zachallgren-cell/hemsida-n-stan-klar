const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type'
};

type DiscountCode = {
  discount_type: 'percentage' | 'fixed';
  discount_value: number;
  starts_at: string | null;
  expires_at: string | null;
  max_uses: number | null;
  times_used: number;
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

function calculateDiscount(code: DiscountCode, originalPrice: number) {
  const rawDiscount = code.discount_type === 'percentage'
    ? Math.round(originalPrice * code.discount_value / 100)
    : code.discount_value;
  return Math.min(Math.max(rawDiscount, 0), Math.max(originalPrice - 1, 0));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const body = await req.json();
    if (body?.referralPreview === true) {
      const email = String(body.email || '').trim().toLowerCase();
      if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) return jsonResponse({amount:0,kind:null});
      const url = Deno.env.get('SUPABASE_URL');
      const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
      if (!url || !key) return jsonResponse({error:'Rabatten kunde inte kontrolleras.'},503);
      const headers = {apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'};
      const ip = req.headers.get('x-forwarded-for')?.split(',')[0] || 'unknown';
      const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${key}:referral-preview:${ip}`));
      const hash = Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
      const rate = await fetch(`${url}/rest/v1/rpc/consume_booking_rate_limit`,{method:'POST',headers,body:JSON.stringify({p_key_hash:hash,p_max_attempts:30,p_window_seconds:600})});
      if (!rate.ok || await rate.json() !== true) return jsonResponse({error:'För många prisförfrågningar.'},429);
      const result = await fetch(`${url}/rest/v1/rpc/referral_booking_preview`,{method:'POST',headers,body:JSON.stringify({p_email:email,p_referral_token:String(body.referralToken || '').slice(0,100)})});
      if (!result.ok) return jsonResponse({error:'Rabatten kunde inte kontrolleras.'},503);
      return jsonResponse(await result.json());
    }
    const code = String(body?.code || '').trim().toUpperCase();
    const originalPrice = Math.round(Number(body?.originalPrice));

    if (!/^[A-Z0-9_-]{3,32}$/.test(code) || !Number.isFinite(originalPrice) || originalPrice <= 0) {
      return jsonResponse({ valid: false, message: 'Rabattkoden är ogiltig.' }, 400);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Supabase secrets are missing' }, 500);
    }

    const now = new Date();
    const query = new URLSearchParams({
      select: 'discount_type,discount_value,starts_at,expires_at,max_uses,times_used',
      code: `eq.${code}`,
      active: 'eq.true',
      limit: '1'
    });
    const response = await fetch(`${supabaseUrl}/rest/v1/discount_codes?${query.toString()}`, {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) {
      console.error('Could not validate discount code', await response.text());
      return jsonResponse({ error: 'Kunde inte kontrollera rabattkoden.' }, 500);
    }

    const rows = await response.json();
    const discount = Array.isArray(rows) ? rows[0] as DiscountCode | undefined : undefined;

    const unavailable = !discount
      || (discount.starts_at && new Date(discount.starts_at) > now)
      || (discount.expires_at && new Date(discount.expires_at) <= now)
      || (discount.max_uses !== null && discount.times_used >= discount.max_uses);

    if (unavailable) {
      return jsonResponse({ valid: false, message: 'Rabattkoden är ogiltig eller har gått ut.' }, 404);
    }

    const discountAmount = calculateDiscount(discount!, originalPrice);

    return jsonResponse({
      valid: true,
      code,
      discountType: discount!.discount_type,
      discountValue: discount!.discount_value,
      discountAmount,
      finalPrice: originalPrice - discountAmount
    });
  } catch (error) {
    console.error('Unhandled validate-discount error', error);
    return jsonResponse({ error: 'Kunde inte kontrollera rabattkoden.' }, 500);
  }
});
