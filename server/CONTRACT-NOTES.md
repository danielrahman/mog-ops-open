# Server a smlouva: odchylky a upřesnění

Smlouva je `spec/API.md` a `spec/api.ts`. Tvary odpovědí server dodržuje přesně podle `api.ts`. Níž je, kde se chování liší, a kde smlouva nechává volnost a server si vybral. Každý bod říká, co z toho plyne pro aplikaci.

## Vstupy a tahy

1. Opakované `POST /v1/inputs` se stejným `requestId` vrátí stejné `requestId` a `entryId`, ale aktuální `status` (třeba `done`), ne původní `queued`. Nový tah nezačne. Když se pod stejným `requestId` liší `kind`, `text` nebo `mediaIds`, server vrátí 409 `conflict`. Offline fronta tedy smí opakovat beze strachu, jen nesmí jedno `requestId` použít pro jiný obsah.
2. Víc než 30 vstupů za minutu dostane 429 `rate_limited`.
3. Chyba modelu nebo přepisu nikdy nepřijde jako HTTP 502. `POST /v1/inputs` vrátí 202 a chyba přijde v události `turn` se `status: "error"` a českým `error` a v uživatelské zprávě se stejným textem. Kód `model_error` server zatím nepoužívá.
4. Uživatelská zpráva se nahrazuje (stejné id) při každé změně stavu: `queued`, `transcribing`, `thinking`, `done` nebo `error`, a s ní přijde událost `turn`. Přepis hlasovky se do zprávy doplní hned po přepsání, ještě před stavem `thinking`.
5. Pořadí na konci tahu: finální zpráva kouče (`streaming: false`), reporty, uživatelská zpráva `done`, `turn: done` a `changed`. Reporty přijdou až po odpovědi, i když model zapisoval před ní, a ukazují jídlo nebo trénink tak, jak vypadá na konci tahu. Jedno jídlo nebo trénink má v tahu nejvýš jeden report.
6. Fotky HEIC: `PUT /v1/media/:id` je přijme, protože je `api.ts` uvádí, ale fototah je odmítne českou chybou, protože je neumí přečíst zmenšování obrázků ani modely. Aplikace má fotky posílat jako JPEG.
7. `mediaId` je `m_` a UUID v libovolné velikosti písmen (iOS posílá velká). V R2 se ukládá malými písmeny, oba zápisy vedou na stejný soubor.
8. Fotka jde k modelu zmenšená na nejvýš 1568 × 1568 px a 1,4 MB. Originál zůstává v R2.

## Události

9. Delty nemusí obsahovat celý text. Konec každého požadavku na model, dopsaný v posledních 100 ms, přijde jen ve finální zprávě, a krátká odpověď nemusí mít deltu žádnou. Aplikace má text rozepsané zprávy vždy nahradit textem finální zprávy. Když model napíše text před voláním nástroje a pak odpověď, přijdou v deltách jako dva odstavce oddělené `\n\n` a finální zpráva obsahuje oba.
10. Události server drží 30 dnů, smlouva žádá aspoň 7. Když `after` převyšuje poslední `seq` na serveru, bere se jako 0: klient po resetu serveru dostane všechno znovu od začátku.

## Nastavení

11. `PATCH /v1/settings` přijímá navíc `stt: { provider: "openai" | "workers-ai", model?: string }`. Bez `model` se vezme první model poskytovatele. `Settings.stt` v GET odpovídá smlouvě. Ostatní neznámé klíče vrátí 400.
12. `fast: true` znamená u Claude fast mode (jen Opus 5.5 a Fable 5.2) a u OpenAI priority processing (všechny nabízené modely). Pro jiné modely vrátí PATCH 400 s českou zprávou. Oba režimy stojí dvojnásobek a odhad útraty s tím počítá.
13. Když chybí `effort`, běží chat na Terra nebo Luna bez reasoningu. Jinde platí výchozí úroveň role: weekly `high`, photo `medium`, chat `low`. Claude nikdy neběží bez přemýšlení.
14. `Settings.usage.usd` je cena tokenů podle Pi, k ní cena přepisu podle délky hlasovky a příplatek za `fast`. `messages` počítá tahy na poskytovatele, přepis hlasovky se počítá jako zpráva OpenAI. `since` je den prvního spuštění serveru.

## Hra a čísla

15. Týden ve streaku je kalendářní, pondělí až neděle, a popisky Po až Ne sedí na data, jak říká komentář v `api.ts`. `fixtures/today.json` ukazuje posledních 7 dnů končících dneškem s popisky Po až Ne, takže úterý 2026-12-08 tam má popisek Po. Mock aplikace se tu od serveru liší.
16. `Today.remaining` může být záporné, když je den nad cílem.
17. XP za jídlo, trénink, rekordy, váhu a péči o vzhled přibývá hned při zápisu. Při uzavření dne přibude XP za splněné mise, kalorie v rozmezí, samotné uzavření a bonus za streak (nejvýš 30). `DayClose.xp` vypisuje jen položky z uzavření a `xpTotal` je jejich součet. Postup na další úroveň může přijít už po jídle, se systémovou zprávou „Postup na úroveň N“ a větou kouče `promoted` v poli `mascot`. Pole `mascot` a `rank` si nechávají staré názvy, aby nainstalovaná aplikace dál fungovala. `DayClose.promoted` je pak `false`, pokud uzavření nepřekročí další hranici.
18. Minulý logický den s aktivitou, který nikdo neuzavřel, se uzavře automaticky ke svému konci se systémovou zprávou „Den 13. 12. 2026 uzavřen automaticky“, aby XP nepropadlo. Server to kontroluje při `GET /v1/today`, `GET /v1/progress` a `POST /v1/day/close`.
19. Čísla v `Progress.checkin` (`daysLogged`, `avgKcal`, `avgP`, `verdict`) počítá vždy server z posledních 7 dnů. Okno končí dneškem, když je uzavřený, jinak včerejškem. `summary` je text modelu role weekly, pokud doběhl po uzavření neděle (ručním i automatickém) pro tento nebo minulý týden. Jinak ho napíše server.
20. `POST /v1/brief/:id/another` spustí tichý tah bez uživatelské zprávy a bez zprávy kouče. Starý návrh dostane stav `dismissed` a nový se objeví v `Today.brief` po události `changed: ['today']`. Opakované `another` na stejný návrh nic nového nespustí. `accept` na zrušený návrh a `another` na přijatý vrátí 409.
