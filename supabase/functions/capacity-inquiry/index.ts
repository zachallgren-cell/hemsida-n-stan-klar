import {readJsonWithLimit} from '../_shared/read-json.ts';
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type'};
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{...cors,'Cache-Control':'no-store'}});
Deno.serve(async(req)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors});
 if(req.method!=='POST')return response({error:'Method not allowed'},405);
 try{
 const p=await readJsonWithLimit(req,32*1024) as Record<string,unknown>;
 if(p.consentAccepted!==true||typeof p.name!=='string'||p.name.trim().length<2||p.name.length>100||typeof p.email!=='string'||typeof p.phone!=='string'||(!p.email&&!p.phone)||typeof p.request!=='string'||p.request.length>4000)return response({error:'Ange namn, kontaktväg och önskemål.'},400);
 if(p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email))return response({error:'Ange giltig mejladress.'},400);
 const url=Deno.env.get('SUPABASE_URL'),secret=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');if(!url||!secret)throw Error('Missing secrets');
 const headers={apikey:secret,Authorization:`Bearer ${secret}`,'Content-Type':'application/json'};
 const ip=req.headers.get('cf-connecting-ip')||req.headers.get('x-forwarded-for')?.split(',')[0]||'unknown';
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secret+':capacity-inquiry:'+ip)))).map(b=>b.toString(16).padStart(2,'0')).join('');
 const limit=await fetch(`${url}/rest/v1/rpc/consume_booking_rate_limit`,{method:'POST',headers,body:JSON.stringify({p_key_hash:hash,p_max_attempts:5,p_window_seconds:3600})});
 if(!limit.ok)throw Error('Rate limit unavailable');if(await limit.json()!==true)return response({error:'För många försök. Försök senare.'},429);
 const saved=await fetch(`${url}/rest/v1/rpc/capacity_submit_inquiry`,{method:'POST',headers,body:JSON.stringify({p_data:p})});
 if(!saved.ok)return response({error:'Förfrågan kunde inte sparas. Kontrollera kontaktuppgifterna.'},400);
 return response({received:true,id:await saved.json()});
 }catch{return response({error:'Förfrågan kunde inte tas emot. Försök igen.'},503);}
});
