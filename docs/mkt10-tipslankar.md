# MKT-10 – personliga tipslänkar

Byggt och lokalt verifierat 2026-12-03. Ingen produktionsdatabas, kund eller mejlinkorg har ändrats.

## Aktuell regel: 200 kr till båda

Uppdaterat efter användarens förtydligande: den nya kunden får 200 kr välkomstrabatt direkt på sin första bokning via en giltig tipslänk. Tipsaren får en separat rabatt på 200 kr först när den nya kundens första puts är utförd och betald. Flera lyckade tips ger flera rabatter, högst en per putsning.

Installera även `20261203193917_mkt10_both_customers_discount.sql` efter den första MKT-10-migrationen. Belöningsregistret har nu typerna `welcome` och `reward`, med unik välkomstrabatt respektive belöning per tipsad kund och ursprungsbokning. Välkomstrabatten reserveras och prisjusteras i samma transaktion som kundidentifieringen och bokningen. Mejlkön skickar endast `reward`-poster; välkomstrabatten visas i bokningsmejlet.

Ditt tidigare val om rabattkoder gäller båda kredittyperna: koden har företräde och den outnyttjade tips-/välkomstrabatten sparas. Samma befintliga regler för RUT, arbetsandel och obekräftad avbokning återanvänds. Redan sparade bokningar har inte fått sina priser omskrivna.

Bokningens prisförhandsvisning kontrollerar länken och kundens mejladress. En länk utan ännu angiven mejladress visar ett preliminärt första-bokningspris; befintlig kund och ogiltig länk får ingen ny välkomstrabatt. Bokningsinbjudningar från vårpaxning förmedlar också den sparade tipskopplingen till prisöversikten.

Senaste verifiering: **188 godkända automatiserade tester, 0 fel**, samt **7 godkända konkurrenskontroller på riktig PostgreSQL 15.20** med båda migrationerna. De nya testerna verifierar bland annat omedelbar rabatt, separat senare belöning, exakt ett tipsarmejl, inga extra rabatter för befintlig/egen/ogiltig länk, kodföreträde, avbokning, rollback och samma kund vid samtidiga anrop.

Webbläsaren visade användarens aktuella testbokning med **1 069 kr i stället för 1 269 kr**, med en tydlig rad ”Välkomstrabatt via tipslänk — 200 kr”. Sammanställningen lämnades öppen och oskickad så att användaren kan bekräfta bokningen själv. Befintliga lokala testkunder, bokningar, mejl och tipslänkar återlästes från en syntetisk snapshot vid uppdateringen.

Deploya även uppdaterad `booking-invitation` tillsammans med tidigare listade funktioner. Riktig mejlleverans, cron och Stripe-testwebhook i en driftad Supabase-testinstallation återstår fortfarande. Produktionssäsongens stängning är oförändrad.

## Ursprunglig leverans och verifiering

- Varje CRM-kundkort får en unik, slumpmässig UUID-länk. Befintliga bokningskunder materialiseras enligt befintlig CRM-matchning: normaliserad mejladress, telefon när mejl saknas. Befintliga kundkort behåller sina ID:n. Länken är oföränderlig vid kunduppdateringar.
- Kundportalen visar länken, kopieringsknapp och antal tillgängliga rabatter. Klartmejlet använder samma länkkonstruktion och token. Länken kan användas av flera personer.
- Bokningen skickar tipslänkens token separat från analysdata. Databasen avgör kundidentitet, avvisar egna/befintliga kunders tips och sparar rätt tipsare på bokningen. Ogiltiga tokens ignoreras. Vårpaxningen sparar också token, och den senare personliga inbjudan hämtar den från reservationen. Säsongsstängningen är bevarad.
- En databastrigger skapar en unik belöning på 200 kr när första besöket är utfört och betalt. Den reagerar på båda statusordningarna och på manuella/Stripe-betalmarkeringar enligt befintliga betalindikatorer. Unika nycklar på kund och ursprungsbokning förhindrar dubbla belöningar.
- Kundkortslås och belöningslås reserverar högst en rabatt i samma transaktion som bokningen sparas. Pris, arbetskostnad och RUT uppdateras enligt befintlig arbetsrabattlogik. Två belöningar används på två bokningar. Transaktionsfel återställer förbrukningen.
- Användarens val: rabattkod har företräde och tipsrabatten sparas. Befintlig arbetsrabattgräns gäller: material/transport påverkas inte och minst 1 kr arbetsandel lämnas kvar.
- Obekräftad bokning som avbokas, förfaller eller tas bort släpper reservationen. Avbokning av bekräftad bokning återställer inte användningen, samma regel som befintlig rabattkod. Inget nytt kundvillkor införs.
- Admins kundvy visar alla kundkort, länkar, kvarvarande/använda rabatter, tipsade bokningar, utförd/betald status, bokningen som använt rabatten och belöningsmejlets status.

## Belöningsmejl

Belöningen är också en beständig köpost. Befintlig `send-booking-reminders` bearbetar kön; befintlig cron kör vid minut 11 varje timme. Utskicket är därför asynkront och kan ta upp till cirka en timme vid normal drift. Köarbetarna använder `FOR UPDATE SKIP LOCKED`, en femminuters lease och en fast Resend-idempotensnyckel per belöning. Kvitterade utskick tas inte igen.

Automatiska omförsök stoppas efter 23 timmar från första försöket för att undvika att en osäker leverans skickas igen efter leverantörens idempotensperiod. Admin visar då ”Kontrollera leverans manuellt”. Kontrollera leverantörens logg före eventuell manuell åtgärd. Mejlfel tar inte bort belöningen.

## Automatiska tester som körts

`npm test`: **186 godkända, 0 fel, 0 överhoppade** i den slutliga körningen. Localhost-behörighet behövdes för befintliga kapacitetstester. Första breda körningen hittade också en ändrad CSP-hash; den har uppdaterats och säkerhetstestet passerar.

De tio nya MKT-10-testerna kör migrationens SQL i PGlite och riktiga Edge-handlers via testtransport. De täcker:

1. Olika/stabila länkar, befintligt kundkort, äldre bokningskund, parallella länkavläsningar och oföränderlig token.
2. Ny kund, återanvänd tipslänk, eget tips, befintlig kund, normaliserad mejladress och ogiltig token.
3. Båda statusordningarna, ingen förtida rabatt, upprepade statusanrop och två belöningar.
4. En rabatt per bokning, olika belöningar på två bokningar, RUT/prisdelar, rabattkodens företräde och saldo.
5. Obekräftad avbokning/borttagning, bekräftad avbokning och återställning vid misslyckad insert.
6. Kölease, misslyckad mejlkvittens, samma nyckel vid omförsök, ett fångat unikt mejl och stopp för sena automatiska omförsök.
7. Anon, vanlig användare, admin AAL1/AAL2 och åtkomstbegränsning till service-RPC:er.
8. Riktiga create-booking, manage-booking, admin-rut-details, complete-booking, validate-discount och send-booking-reminders mot testdatabasen.
9. Exakt samma portal-/klartmejlslänk för både gammal och ny kund; felaktig portaltoken nekas; bekräftelsemejlet använder det sparade rabattpriset.
10. Vårpaxning utan analyscookies och senare bokning via reservationens tipslänk.

Dessutom kördes syntaxkontroll för ändrade JS-/TS-filer och inline-skript samt `git diff --check`.

PGlite kör SQL med serialiserad anslutning. Därför kördes även `tests/referrals-concurrency.mjs` mot en separat riktig **PostgreSQL 15.20** med två oberoende klientanslutningar. Testet håller första transaktionen öppen och kontrollerar i `pg_stat_activity` att den andra väntar på databaslåset innan commit eller rollback görs.

**Sju ytterligare samtidighetskontroller passerade:** stabil äldre kundlänk, överlappande kundskapande, överlappande utförd/betald-status och upprepningar, två rabatter till två överlappande bokningar, en rabatt som två bokningar konkurrerar om, parallella mejlköanspråk med `SKIP LOCKED` samt rollback som släpper rabatten till väntande transaktion. Inga dubbla belöningar eller dubbla förbrukningar skapades.

Tillfälliga testberoenden installerades enbart under `/tmp/mkt10-postgres`, utan ändringar i projektets beroenden:

```sh
npm install --prefix /tmp/mkt10-postgres --no-audit --no-fund --save-exact embedded-postgres@15.20.0-beta.19 pg@8.23.1
MKT10_PG_MODULE_ROOT=/tmp/mkt10-postgres node tests/referrals-concurrency.mjs
```

Klustret lyssnade enbart på `127.0.0.1`, stoppades efter testet och dess data togs bort. PostgreSQL-testet använder den riktiga MKT-10-migrationen med en minimal boknings-/CRM-bas; full Supabase-runtime med tidigare migrationer och PostgREST verifieras separat.

## Webbläsarverifiering

`node tests/referrals-preview.mjs` startar en isolerad testmiljö med riktig migration och riktiga berörda Edge-handlers. Utgående mejl fångas i minnet, produktionsanrop blockeras och övriga adminfunktioner är avstängda. Ingen riktig Supabase-auth eller Resend-leverans används. `MKT10_PREVIEW_SEED=1` lägger dessutom in en syntetisk tipsad bokning för adminstatuskontrollen.

Följande gjordes i de vanliga vyerna:

- Öppnade äldre kundens portal, kontrollerade länk och kopieringsknapp.
- Slutförde ny kunds bokning via tipslänk och personlig testinbjudan i bokningsformuläret; såg rätt tipsare i admin.
- Markerade syntetiskt tipsat jobb utfört via admins vanliga åtgärd: ingen rabatt, utförd Ja/betald Nej.
- Markerade jobbet betalt via admins vanliga åtgärd: 200 kr tillgängligt, utförd Ja/betald Ja.
- Kontrollerade 1 × 200 kr kvar i kundportalen.
- Bokade som tipsaren: prisöversikten visade 749 kr i stället för 949 kr, arbetskostnad 1 198 kr och RUT 599 kr. Slutförde bokningen och såg rätt slutpris.
- Kontrollerade admin: 0 kvar, 1 använd och länk till bokningen som använde rabatten.

Testmiljön startades om mellan bokningskontrollen och den fördjupade adminstatuskontrollen; de är separata isolerade prov. Riktiga slutna handlerflödet kördes också automatiskt i en sammanhängande databas.

Skärmbilder:

![Kundportal med personlig länk och tillgänglig rabatt](mkt10-kundportal.jpg)

![Prisöversikt med automatiskt avdrag](mkt10-prisoversikt.jpg)

## Installation och kvarvarande verifiering

Installera inte bara frontend: migrationen måste installeras först, sedan funktionerna och sist de statiska filerna. Arbetskopian innehåller sedan tidigare andra ej publicerade ändringar; denna leverans har inte publicerats eller committats.

1. Kör tidigare migrationer och `20261203185805_mkt10_customer_referrals.sql` i en befintlig isolerad Supabase-testmiljö.
2. Deploya `create-booking`, `manage-booking`, `complete-booking`, `validate-discount`, `submit-spring-pax` och `send-booking-reminders`, inklusive `_shared/referrals.ts`. Behåll befintliga secrets och använd testavsändare/testmottagare för Resend.
3. Publicera ändrade `booking.js`, `paxning.js`, `hantera-bokning.html`, `betalning.html` och `admin.html` mot testmiljön, med motsvarande befintliga ändringar/dependencies. CSP-hashen i admin är uppdaterad.
4. Kör Supabase advisors och kontrollera riktig PostgREST-, RLS- och MFA-åtkomst.
5. Upprepa vid behov belastningstesterna i den kompletta Supabase-testinstallationen. Själva transaktionskonkurrensen är verifierad lokalt på riktig PostgreSQL 15.20; leverantörens faktiska mejldeduplicering och mottaget mejl återstår.
6. Verifiera riktig leverans till testinkorg, cron, Stripe-testwebhook och hela vårpaxning → skickad inbjudan → bokning i en sammanhängande testinstallation.

Dessa sex steg har inte körts på en driftad Supabase-testserver i den här uppgiften. Ingen produktionspublicering har gjorts.

### Uppdaterad teststart

Den lokala förhandsvisningen öppnar nu även en direkt delad tipslänk i bokningsformuläret. Testservern serverar en lokal variant av `booking.js` med bokningen öppen och bekräftar inskickade bokningar genom en automatisk syntetisk inbjudan. Produktionsfilernas säsongsstängning är oförändrad. Direktbokning genom alla fyra formulärsteg verifierades i webbläsaren; bokningen sparades bekräftad med rätt tipsare och två fångade bokningsmejl. De tio riktade MKT-10-testerna passerade efter ändringen av testtransporten.

Kundportalens saldo visar nu det sammanlagda beloppet, exempelvis ”600 kr att använda”, och antalet rabatter à 200 kr. En rabatt används fortfarande per putsning.

### Guldmejl för tipsarens belöning

Belöningsmejlet har fått en mörkblå/guldig formgivning, tydligt belopp, bokningsknapp och samma information i HTML- och textversion. Mejlet förklarar att kunden bokar på nytt med samma mejladress; då hämtas kundkortets rabatt och visas i prisöversikten. Ingen rabattkod behövs. Redan sparade bokningar ändras inte. Mejlet har även en separat text om belöningen redan har förbrukats före utskicket.

18 riktade tester passerade för mejl, escaping, bokningslänk, bådas rabatt, kundidentitet, rollback och dubbleringsskydd. Testkundens prisförhandsvisning med `old@example.invalid` kontrollerades också mot den körande testservern: 200 kr av typen `reward`. Ingen rabatt förbrukades av den kontrollen.

Testinkorgens belöningsmejl visas med den senaste mallen för granskning utan att det skickas igen eller ändrar utskicksflaggan. Framtida riktiga köutskick använder samma mall. Ingen riktig mejlleverans gjordes i denna designändring. Mailklienter som Gmail och Outlook behöver fortfarande verifieras med avsedda testutskick före publicering.
