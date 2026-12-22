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

## Gratis films

**Home**, **Movies**, **Series**, **Anime** en het zoeken tonen alleen titels die in de app zelf spelen. Titels van Netflix en andere diensten staan onder **Netflix & more**. De speelbare titels komen van:

- **Wikimedia Commons:** alleen vrije bestanden.
- **Internet Archive, speelfilms:** alleen Amerikaanse films die Wikidata als publiek domein vastlegt (een deel via de YouTube-speler).
- **Internet Archive, vaste collecties** (`server/archive.js`): Prelinger Archives, NASA, Universal Newsreels, The Computer Chronicles en Net Cafe. Alleen onderdelen waar publiek domein of Creative Commons bij staat.

De licentie en bron staan bij elke film. Klopt een recht volgens jou niet, zet de bron dan uit onder **Admin**.

## Online zetten

**Gratis proberen (Render):** `render.yaml` staat klaar. Kies op Render **New → Blueprint** en deze opslagplaats. Nog niet op Render zelf getest. Het gratis plan heeft geen vaste opslag: accounts, lijsten en uploads verdwijnen bij elke herstart, ook na 15 minuten zonder bezoekers.

**Voor echt gebruik:**

Draai achter een reverse proxy met HTTPS (Caddy, nginx) die `X-Forwarded-Proto` doorgeeft, en vul het publieke adres in. HTTPS is nodig voor installeren als app en offline kijken. Zet `TRUST_PROXY=1` alleen achter je eigen proxy. Bewaar de map `data/` (database, `secret.key`, back-ups). Er is een `Dockerfile`; die is nog niet gebouwd of getest.

Terugzetten van een back-up: stop de server, verwijder `data/app.db-wal` en `data/app.db-shm`, kopieer het bestand uit `data/backups/` naar `data/app.db` en start opnieuw.

## Analyse en keuzes

- **Bekende films afspelen** kan alleen bij diensten met de rechten. Netflix, Disney+, Prime Video en andere bieden geen API om hun films in een andere app af te spelen. CineHub opent de titelpagina bij die dienst. Die koppeling komt uit Wikidata en zegt niet of de titel nu in Nederland te zien is.
- **In de app afspelen** werkt voor vrije films (officiële YouTube-embeds, Internet Archive), eigen uploads en eigen MP4/HLS-bronnen. Elke bron vereist een licentievermelding.
- **Downloads** alleen voor bronnen waarvan de licentie dat toestaat. Nooit voor YouTube of externe diensten.
- **Opschalen**: de speler maakt beeld onder 1080p in de browser groter en scherper (4K kan ook). Uploads worden op de server omgezet. Opschalen voegt geen echt detail toe en werkt niet op YouTube-video's.
- **Ondertiteling**: Engels staat automatisch aan als een bron die heeft. Ondertiteling in een upload wordt overgenomen; een .srt of .vtt kun je toevoegen.
- **Gegevens**: Wikidata (CC0), TVmaze (CC BY-SA, bronvermelding verplicht), Wikimedia Commons, Internet Archive.
- **Mobiel**: installeerbare web-app voor Android, iOS en desktop. iOS kan downloads wissen bij langdurig niet-gebruik.

## Opbouw

`server/open.js` gratis catalogus · `tmdb.js` TMDB · `uploads.js` uploads en conversie · `external.js` Archive, YouTube, Jikan · `catalog.js` zoeken, aanbevelingen, leeftijdsfilter · `media.js` linkcontrole en downloads · `routes.js` API · `admin.js` beheer · `public/` de app · `seed/` meegeleverde catalogus. Een nieuwe dienst voeg je toe als module naast `external.js`.

## Tests

```bash
npm test
```
```bash
npm run e2e
```

De browsertest vereist Playwright. Tests gebruiken nagebootste diensten met testgegevens uit `test/`.
