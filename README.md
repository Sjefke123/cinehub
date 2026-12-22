# CineHub

Legaal streamingplatform: één catalogus voor films, series en anime, met eigen speler, offline downloads, profielen en beheer.

## Starten

Nodig: Node 22.13 of nieuwer. Er zijn geen andere pakketten nodig.

```bash
npm run admin -- jij@voorbeeld.nl "een-sterk-wachtwoord"
```
```bash
npm start
```

Open http://localhost:8080 en maak een account. De catalogus zit er al in; er is geen sleutel nodig. De server werkt hem elke week zelf bij.

Optioneel, onder **Admin → APIs and settings**:

| Instelling | Voegt toe |
|---|---|
| TMDB-leestoken | Filmposters voor alle films, trailers en actuele beschikbaarheid in Nederland |
| Google client-ID en secret | De knop "Continue with Google". Callback: `https://jouwdomein/api/google/callback` |
| SMTP en publiek adres | Herstelmail. Zonder SMTP maakt de beheerder een herstellink |

Voor uploads met opschaling moet `ffmpeg` op de server staan.

## Wat speelt er in de app

Elke kaart zegt eerlijk wat je krijgt: **PLAY** (hele film of aflevering), **CLIPS** (korte fragmenten), **TRAILER** of **OTHER SITE** (opent bij de dienst zelf). De bronnen:

- **Bekende anime** (`server/anime.js`): losse afleveringen en hele seizoenen die de uitgever zelf gratis op YouTube zet (Crunchyroll, RetroCrush, TMS, It's Anime). De kaart toont hoeveel afleveringen hier spelen.
- **Lange lijsten** (`server/library.js`, `seed/library.json.gz`): ruim 10.000 hele afleveringen en een paar bekende films van de eigen kanalen van de uitgevers, per serie en per seizoen.
- **Officiële YouTube-kanalen** (`server/channels.js`): films, afleveringen en trailers van de maker zelf, in de speler van YouTube. Elke dag komen nieuwe video's erbij. Een video komt er alleen in als YouTube zegt dat hij op andere sites mag spelen, in het land van de server.
- **Wikimedia Commons en Internet Archive** (`server/free.js`): vrije films vanaf 2000 in HD, ook te downloaden.

De licentie en bron staan bij elke titel. Klopt een recht volgens jou niet, zet de bron dan uit onder **Admin**.

**Kids:** `kids` op een titel is een redactionele keuze, geen leeftijdskeuring. Een officiële keuring gaat altijd voor. Zonder keuring én zonder die keuze is een titel onzichtbaar in een kinderprofiel. Per profiel zijn er een pincode, maximale leeftijd, schermtijd, geblokkeerde titels en een kijkoverzicht.

**Koppelingen** staan in `server/adapters.js`: status, controle, synchronisatie en aan/uit onder **Admin → Providers**.

## Online zetten

**Gratis proberen (Render):** `render.yaml` staat klaar. Kies op Render **New → Blueprint** en deze opslagplaats. Draait daar. Het gratis plan heeft geen vaste opslag: accounts, lijsten en uploads verdwijnen bij elke herstart, ook na 15 minuten zonder bezoekers.

**Voor echt gebruik:**

Draai achter een reverse proxy met HTTPS (Caddy, nginx) die `X-Forwarded-Proto` doorgeeft, en vul het publieke adres in. HTTPS is nodig voor installeren als app en offline kijken. Zet `TRUST_PROXY=1` alleen achter je eigen proxy. Bewaar de map `data/` (database, `secret.key`, back-ups). Er is een `Dockerfile`; die is nog niet gebouwd of getest.

Een back-up terugzetten kan onder **Admin → Backups**; het gebeurt bij de volgende start. De oude database blijft bewaard als `data/backups/before-restore-*.db`.

## Analyse en keuzes

- **Bekende films afspelen** kan alleen bij diensten met de rechten. Netflix, Disney+, Prime Video en andere bieden geen API om hun films in een andere app af te spelen. CineHub opent de titelpagina bij die dienst. Die koppeling komt uit Wikidata en zegt niet of de titel nu in Nederland te zien is.
- **In de app afspelen** werkt voor vrije films (officiële YouTube-embeds, Wikimedia Commons, Internet Archive), eigen uploads en eigen MP4/HLS-bronnen. Elke bron vereist een licentievermelding.
- **Downloads** alleen voor bronnen waarvan de licentie dat toestaat. Nooit voor YouTube of externe diensten.
- **Opschalen**: de speler maakt beeld onder 1080p in de browser groter en scherper (4K kan ook). Uploads worden op de server omgezet. Opschalen voegt geen echt detail toe en werkt niet op YouTube-video's.
- **Ondertiteling**: Engels staat automatisch aan als een bron die heeft. Ondertiteling in een upload wordt overgenomen; een .srt of .vtt kun je toevoegen.
- **Gegevens**: Wikidata (CC0), TVmaze (CC BY-SA, bronvermelding verplicht), Wikimedia Commons, Internet Archive.
- **Mobiel**: installeerbare web-app (knop **Install app** op Home) voor Android, iOS en desktop. iOS kan downloads wissen bij langdurig niet-gebruik.

## Opbouw

`server/open.js` gratis catalogus · `tmdb.js` TMDB · `uploads.js` uploads en conversie · `external.js` Archive, YouTube, Jikan · `channels.js` officiële kanalen en trailers · `adapters.js` koppelingen · `extra.js` ouderlijk toezicht, recensies, kalender, anime, watch party · `catalog.js` zoeken, aanbevelingen, leeftijdsfilter · `media.js` linkcontrole en downloads · `routes.js` API · `admin.js` beheer · `public/` de app · `seed/` meegeleverde catalogus. Een nieuwe dienst voeg je toe in `adapters.js`.

## Tests

```bash
npm test
```
```bash
npm run e2e
```

De browsertest vereist Playwright. Tests gebruiken nagebootste diensten met testgegevens uit `test/`.
