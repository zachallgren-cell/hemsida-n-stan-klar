import { emailDocument } from './email-presentation.ts';
/** Service-only access. Portal callers must verify their management token first. */
export function referralLink(siteUrl: string, token: string) {
  return `${siteUrl.replace(/\/+$/, '')}/bokning.html?tips=${encodeURIComponent(token)}`;
}
export async function referralSummary(url: string, key: string, bookingId: string) {
  const response = await fetch(`${url}/rest/v1/rpc/referral_customer_summary`, {
    method: 'POST', headers: {apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},
    body: JSON.stringify({p_booking_id:bookingId})
  });
  if (!response.ok) throw new Error('referral_summary_failed');
  return await response.json() as {token:string;available:number} | null;
}

function escapeReferralHtml(value: string) {
  return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
}

/** Email-safe tables and inline styles; no scripts, external fonts or tracking. */
export function buildReferralRewardEmail(input: {email:string;siteUrl:string;contactEmail?:string;used?:boolean}) {
  const siteUrl = input.siteUrl.replace(/\/+$/, '');
  const bookingUrl = `${siteUrl}/bokning.html`;
  const email = escapeReferralHtml(input.email);
  const contact = escapeReferralHtml(input.contactEmail || 'info@bergafonsterputs.se');
  const used = input.used === true;
  const intro = used
    ? 'Din rekommendation blev en utförd och betald putsning. Som tack fick du 200 kr i tipsrabatt, som du redan har använt på en bokning.'
    : 'Din rekommendation har blivit en utförd och betald putsning. Som tack har du nu fått 200 kr i tipsrabatt, sparat på ditt kundkort.';
  const instructions = used
    ? 'De här 200 kronorna är redan inräknade på din bokning. Tipsa gärna fler vänner för att samla nya rabatter.'
    : 'Boka en ny putsning och ange samma mejladress som det här mejlet skickats till. Vi hittar rabatten på ditt kundkort och drar av 200 kr direkt i prisöversikten. Ingen kod behövs.';
  const text = [
    'Tack för ditt tips!',
    '200 kr i tipsrabatt',
    intro,
    used ? 'Rabatten är redan använd.' : 'Så använder du rabatten',
    instructions,
    ...(!used ? [`Boka med mejladressen: ${input.email}`, 'Rabatten gäller nästa nya bokning. En redan sparad bokning ändras inte i efterhand.', 'En tipsrabatt används per putsning. Använder du en rabattkod först sparas tipsrabatten till en senare bokning.'] : []),
    `Boka nästa puts: ${bookingUrl}`,
    'Tack för att du tipsar om Berga Fönsterputs. Vi ses vid nästa puts!'
  ].join('\n\n');
  const html = emailDocument(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Din tipsrabatt är klar · Berga Fönsterputs</title><style>
    @media only screen and (max-width:600px) {
      .reward-shell { padding:16px 10px !important; }
      .reward-content { padding:26px 22px !important; }
      .reward-hero { padding:34px 22px !important; }
      .reward-amount { font-size:64px !important; }
      .reward-title { font-size:30px !important; }
      .reward-button { display:block !important; }
    }
  </style></head><body style="margin:0;background:#eef2f4;font-family:Arial,Helvetica,sans-serif;color:#173042;">
    <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${used ? 'Tack för ditt tips. Dina 200 kr har redan använts på en bokning.' : 'Du har fått 200 kr. Boka med samma mejladress så räknas rabatten av automatiskt.'}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f4;"><tr><td class="reward-shell" align="center" style="padding:36px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #dfe5e8;border-radius:20px;overflow:hidden;">
        <tr><td align="center" style="padding:24px;border-top:5px solid #d2ad54;background:#ffffff;"><img src="${escapeReferralHtml(siteUrl)}/logo-compact.png" alt="Berga Fönsterputs" width="48" height="48" style="display:block;width:48px;height:48px;margin:0 auto 10px;"><p style="margin:0;font-size:17px;font-weight:700;letter-spacing:-.3px;color:#173042;">Berga Fönsterputs</p></td></tr>
        <tr><td class="reward-hero" align="center" style="padding:40px 32px 38px;background:#12313d;">
          <p style="margin:0 0 16px;color:#e4c880;font-size:13px;font-weight:700;letter-spacing:2px;">ETT TACK FRÅN OSS</p>
          <h1 class="reward-title" style="margin:0 0 22px;color:#ffffff;font-size:36px;line-height:1.2;font-weight:700;letter-spacing:-1px;">Tack för ditt tips.</h1>
          <p class="reward-amount" style="margin:0;color:#ebcc7f;font-size:80px;line-height:1.05;font-weight:700;letter-spacing:-3px;">200 kr</p>
          <p style="margin:12px 0 0;color:#e9eff1;font-size:18px;line-height:1.5;">${used ? 'i intjänad tipsrabatt' : 'i tipsrabatt till nästa bokning'}</p>
          ${used ? '<p style="display:inline-block;margin:20px 0 0;padding:7px 13px;border:1px solid #79919a;border-radius:20px;color:#ffffff;font-size:14px;">Redan använd</p>' : ''}
        </td></tr>
        <tr><td class="reward-content" style="padding:30px 32px 32px;">
          <p style="margin:0 0 24px;color:#4b6170;font-size:16px;line-height:1.75;">${intro}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eadbb5;border-radius:12px;background:#fffbf1;"><tr><td style="padding:22px;">
            <h2 style="margin:0 0 10px;color:#173042;font-size:19px;line-height:1.4;">${used ? 'Rabatten är redan inräknad' : 'Så använder du dina 200 kr'}</h2>
            <p style="margin:0;color:#4b6170;font-size:16px;line-height:1.75;">${instructions}</p>
            ${!used ? `<p style="margin:16px 0 0;color:#5e573f;font-size:14px;line-height:1.6;">Din mejladress<br><strong style="color:#173042;font-size:16px;overflow-wrap:anywhere;word-break:break-word;">${email}</strong></p>` : ''}
          </td></tr></table>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;"><tr><td align="center" style="border-radius:10px;background:#d2ad54;"><a class="reward-button" href="${escapeReferralHtml(bookingUrl)}" style="display:block;padding:17px 22px;border:1px solid #d2ad54;border-radius:10px;color:#122d38;font-size:16px;line-height:1.4;font-weight:700;text-decoration:none;">Boka nästa puts</a></td></tr></table>
          ${!used ? '<p style="margin:20px 0 0;color:#617381;font-size:14px;line-height:1.7;">En tipsrabatt används per putsning. Använder du en rabattkod först sparas tipsrabatten. Rabatten gäller en ny bokning och ändrar inte priset på en redan sparad tid.</p>' : ''}
          <p style="margin:26px 0 0;color:#173042;font-size:16px;line-height:1.7;">Tack för att du tipsar om oss.<br><strong>Vi ses vid nästa puts!</strong></p>
        </td></tr>
        <tr><td align="center" style="padding:20px 24px;border-top:1px solid #e7ecef;background:#f8fafb;color:#617381;font-size:14px;line-height:1.7;">Berga Fönsterputs<br>Har du frågor? Svara på mejlet eller skriv till<br><a href="mailto:${contact}" style="color:#084f74;text-decoration:underline;">${contact}</a></td></tr>
      </table>
    </td></tr></table>
  </body></html>`);
  return {subject:'Din tipsrabatt på 200 kr är klar',html,text};
}

export async function deliverReferralEmails(config: {supabaseUrl:string;serviceRoleKey:string;resendApiKey:string;fromEmail:string;contactEmail:string;siteUrl?:string}) {
  const headers = {apikey:config.serviceRoleKey,Authorization:`Bearer ${config.serviceRoleKey}`,'Content-Type':'application/json'};
  const claimed = await fetch(`${config.supabaseUrl}/rest/v1/rpc/claim_referral_emails`,{method:'POST',headers,body:'{}'});
  if (!claimed.ok) throw new Error('referral_email_claim_failed');
  const rows = await claimed.json();
  let failed = false;
  for (const row of rows) {
    try {
      if (!row.email) throw new Error('referral_email_missing');
      const message = buildReferralRewardEmail({email:row.email,siteUrl:config.siteUrl || 'https://bergafonsterputs.se',contactEmail:config.contactEmail,used:Boolean(row.used_booking_id)});
      const sent = await fetch('https://api.resend.com/emails', {method:'POST',headers:{Authorization:`Bearer ${config.resendApiKey}`,'Content-Type':'application/json','Idempotency-Key':`referral-reward-${row.id}`},body:JSON.stringify({from:config.fromEmail,to:[row.email],reply_to:config.contactEmail,...message})});
      if (!sent.ok) throw new Error('referral_email_delivery_failed');
      const saved = await fetch(`${config.supabaseUrl}/rest/v1/referral_rewards?id=eq.${encodeURIComponent(row.id)}&email_claimed_at=eq.${encodeURIComponent(row.email_claimed_at)}`,{method:'PATCH',headers,body:JSON.stringify({email_sent_at:new Date().toISOString()})});
      if (!saved.ok) throw new Error('referral_email_ack_failed');
    } catch { failed = true; }
  }
  if (failed) throw new Error('referral_email_batch_failed');
}
