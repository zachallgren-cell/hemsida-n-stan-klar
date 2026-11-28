# ADM-07 – Tillgänglighet och arbetspass

Implementerat lokalt i befintlig Bemanning-vy och personalportal. Ingen AGENTS.md finns i projektet eller dess överordnade mappar. Befintliga lokala ändringar har bevarats.

## Användning

- Personal registrerar **kan inte jobba**, antingen hela dagen eller ett tidsintervall. Åtta veckor räknas från dagens datum i Europe/Stockholm. Navigeringen visar sju dagar åt gången, totalt 56 dagar. Blockeringar kan tas bort av ägaren. Ingen orsak behöver registreras.
- Martin eller annan befintlig MFA-verifierad admin använder Bemanning. Kalendern visar personalens hinder och tilldelade pass tillsammans. Utan blockering står **Inga hinder registrerade**. Personalfilter finns.
- Befintlig funktion för att skapa personalpass från kundbokningar och befintliga tilldelnings-/avbemanningsfunktioner återanvänds. Pass måste ha känd längd för att kunna tilldelas. Varje överlapp med blockering eller annat aktivt pass stoppar tilldelningen i databasen. Angränsande intervall tillåts.
- Personal ser omedelbart sparade tilldelningar i kalender och befintliga jobbvyer: **Tilldelat – väntar på bekräftelse**, sedan **Bekräftat** efter knappen **Bekräfta pass**. Öppna kalendrar hämtar nytt innehåll var 30:e sekund när användaren inte redigerar; Uppdatera schema fungerar också.
- Beständiga aviseringar följer ADM-03:s mönster för interna notiser: databaslagrade händelser, mottagare, version och unik nyckel. Personalen får tilldelning, tidsändring och 24-timmarspåminnelse. Planerare får 48-timmarseskalering. Aviseringarna visas ovanför kalendern och kvitteras när passet bekräftas. Den aktuella versionens eskalering visas tills kvittens eller borttagen tilldelning.
- Pass som saknar tillräckligt många kvittenser inom två kalenderveckor markeras. Fullt tilldelat och bekräftat är separata mått.
- Kalenderns **Ändra passets tid** sparar lokal tid via servern och kontrollerar den version planeraren läste. Ändring av start eller längd via andra befintliga databasflöden, inklusive ändrad kundbokning och arbetsorder, startar också en ny version, nya notiser och nya frister. Gamla kvittenser sparas mot den gamla tiden.
- En ny blockering kan överlappa ett redan tilldelat pass. Den sparas och båda rollerna ser konflikten. Tilldelningen ligger kvar. Endast admin kan ta bort en administrativ tilldelning. Vid sjukdom/viktigt förhinder uppmanas personalen att kontakta Martin direkt.

## Databas och driftsättning

Migration: `supabase/migrations/20261128120026_adm07_staff_availability.sql`.

Den utökar `staff_jobs` med `schedule_version` och `staff_job_assignments` med aktuell version, begärd/bekräftad kvittens samt påminnelse-/eskaleringstid. Nya tabeller:

| Tabell | Innehåll |
| --- | --- |
| `staff_unavailability` | Ägarbundna start-/slutintervall, heldagsmarkering |
| `staff_assignment_versions` | Tilldelning, versionsnummer, tid/längd och vem som kvitterade när |
| `staff_notifications` | Mottagare, händelse, version och lästid |

Alla nya tabeller har RLS och skrivs/läses genom behörighetskontrollerade RPC:er. Direkt skrivning till tilldelningar från webbläsarrollen stängs för att skydda kvittenser och historik. Befintliga admin-RPC:er fungerar fortsatt. Databastriggers skyddar även befintlig paxning och tidsändring. Personrader låses vid konfliktkontroll för att serialisera samtidiga tilldelningar/blockeringar; en eventuell deadlock rullar tillbaka transaktionen.

Migrationen behåller befintliga tilldelnings-ID:n. Aktiva tilldelningar får en första versionspost och begäran om uttrycklig kvittens från migreringstidpunkten. `staff_list_jobs` utökas med `my_confirmed_at`; `staff_get_job` utökas med tilldelnings-ID, källa, version och kvittenstid. Historiska kvittenser skrivs inte om vid tidsändringar. Befintliga `staff_time_entries.job_id/staff_user_id` fungerar fortsatt. Kommande tidrapportering kan referera till tilldelningens ID och dess versionspost för uppgift om vem som var tilldelad till vilken tid, även efter avbemanning.

Kör migrationen i ordinarie granskat driftsättningsflöde och publicera tillsammans:

- `staff-planning.js` och `staff-planning.css`
- `personal.html` och `personal.js`
- `admin.html` och `admin-workforce.js`

När `pg_cron` finns registreras `adm07-staff-reminders`, var femte minut, som anropar `private.staff_refresh_reminders()`. Kontrollera efter driftsättning:

```sql
select jobname, schedule, active from cron.job where jobname = 'adm07-staff-reminders';
```

Lokala testdatabasen saknar pg_cron; där körs själva påminnelsefunktionen direkt. Om pg_cron inte är installerat måste jobbet schemaläggas i målmiljön. Kalenderhämtning uppdaterar också förfallna påminnelser. Unik nyckel `(assignment_id, schedule_version, kind)`, radlås och transaktioner gör upprepade jobb idempotenta. Driftsättning och verklig cron-exekvering i produktion har inte utförts.

## Verifierat

Automatiska tester använder riktig PostgreSQL via PGlite och riktig DOM via jsdom med syntetiska person-/adminidentiteter:

- hel-/deldagsblockering, borttagning, 56-dagarsgräns och ägarkontroll;
- nekad tilldelning vid varje överlapp, tillåten angränsande blockering/pass;
- dubbelbokning även genom den befintliga paxningsfunktionen;
- omedelbart synlig tilldelning, notis, personlig kvittens och idempotent kvittens;
- 23 timmar utan påminnelse, 25 timmar med en påminnelse, 49 timmar med en eskalering; upprepade jobb skapar inga dubbletter; försenade kvittenser eskaleras även efter passets start, medan avbrutna pass undantas;
- tidsändring återställer kvittens/frister, skapar ny notis och avvisar en kvittens för den gamla versionen;
- ny överlappande blockering behåller tilldelningen och visar konflikt;
- migrering av befintlig tilldelning bevarar identitet, historik och kopplingen till befintliga tidposter;
- ändrad kundbokning återställer kvittensen via befintlig synkronisering;
- personal får inte planera, läsa andras uppgifter eller kvittera andras pass; admin utan AAL2 och anonym användare nekas;
- svenska datum och 23-/25-timmarsdagar vid sommar-/vintertidsgränser;
- misslyckad sparning behåller formulärdata; sena nätverkssvar återställer inte schemat efter utloggning.

Manuellt i lokal webbläsare: planerare med tvåveckorsvarningar och 48-timmarsnotiser; personal med synliga tilldelningar/påminnelser, lyckad **Bekräfta pass**, ändrad status och kvarvarande konflikt. Kontrollerat i webbläsarens smala standardvy.

Kör tester: `node --test tests/staff-planning*.test.mjs`. Lokal interaktiv förhandsvisning: `node tests/staff-planning-preview.mjs` på `http://127.0.0.1:8777`. Förhandsvisningen använder endast syntetiska uppgifter och en separat minnesdatabas.

Slutkontroll: `npm run lint` godkänd och hela `npm test` godkänd, 169 tester. De fyra kapacitetstester som startar en lokal HTTP-server krävde körning med lokal serveråtkomst utanför sandboxen. Nya ADM-07-tester passerar även i sandboxen. Ingen faktisk parallell fleranslutningskörning eller hosted Supabase-advisor har körts; låsning och behörigheter granskas i SQL och behörighetsfallen exekveras i PGlite.

De två ADM-07-migreringarna körs i ordning efter ADM-02 och ADM-05. Den andra migreringen gör platstid och restid separata och räknar med resan före ankomst vid konflikter. Förhandsvisa de fullständiga sidorna med `node tests/system-preview.mjs 8781`. Admin- och personalvyerna använder syntetiska uppgifter och lokala anrop.
