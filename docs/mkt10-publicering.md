# MKT-10 – publicering 3 december 2026

Releasen bygger på main 73a8d8b. Den publicerar endast MKT-10 ovanpå den befintliga webbplatsen; företagsminne och agentutkast i arbetskopian ingår inte.

## Installerat

Två MKT-10-migreringar samt create-booking, manage-booking, complete-booking, validate-discount, booking-invitation, submit-spring-pax och send-booking-reminders. Befintliga JWT-inställningar och secrets behölls. Utskicksjobbet är aktivt varje timme vid minut 11.

17 befintliga kundkort fick 17 unika tipslänkar. Inga identifierade äldre bokningar saknar kundkoppling. Ingen retroaktiv belöning skapades.

## Verifierat

- Arbetskopians fulla automatiska svit: 190 godkända, 0 fel.
- Slutreleasen på senaste main: 103 godkända, 0 fel.
- npm run lint och git diff --check utan fel.
- Sju PostgreSQL-konkurrenstester kördes tidigare för databaslås, dubbleringsskydd, parallell rabattförbrukning, köanspråk och rollback.
- Produktions-RPC: ny vän via giltig tipslänk får förhandsvisning 200 kr; ogiltig länk och befintlig kund utan saldo får 0 kr.
- Publicerad validate-discount svarade HTTP 200 med 0 kr för ogiltig testlänk.
- Nya RPC:er och triggerfunktioner är inte körbara av anon/authenticated. Sökvägar är låsta. Saldo-tabellen har RLS och administratörspolicy.
- Lokala vanliga boknings-, portal- och adminvyer testades tidigare med testkunder och fångade mejl.

## Återstår efter installation

Faktisk mottagning av belöningsmejl, leverantörens idempotens och Stripe-testwebhook har inte verifierats i produktion. Inga riktiga kundbokningar eller kundutskick skapades för releasetestet. Ordinarie säsongsstängning ligger kvar; tipslänkar följer befintlig vårpaxning/inbjudan och reserverar inte en ledig tid.

Supabase advisors har även befintliga fynd utanför MKT-10, bland annat puts_gp_public_leaderboard. Denna release ändrar inte dem.

Teknisk bakgrund och tidigare lokala prov finns i mkt10-tipslankar.md. Dess avsnitt om ej publicerat arbete beskriver läget före denna publicering.
