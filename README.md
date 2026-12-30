# MOG OPS

**Aplikace na jídlo a posilování s AI koučem. Ty mogguješ, on zapisuje.**

Napíšeš „kotleta a velký Birell“ a jídlo je zapsané. Vyfotíš talíř a je zapsaný taky. Nadiktuješ „kladka 47 a půl, jedenáct, deset, devět, poslední na doraz“ a máš hotový záznam z tréninku. Gramy do tabulek ťukat nemusíš.

Udělal jsem si ji pro sebe a teď si ji může spustit každý. Běží na tvém serveru a s tvým API klíčem, takže svoje data máš u sebe.

*English: a self-hosted food and lifting tracker for iPhone with an AI coach that turns your selfie into your app icon. Bring your own Cloudflare account and your own OpenAI or Anthropic key. The app and the coach speak Czech only.*

## Nahraješ selfie, dostaneš mog ikonu

![Dvě mog ikony na ploše iPhonu](docs/obrazky/ikony.png)

*Vlevo jsem já, vpravo člověk, kterého vymyslela AI.*

- **Ikona:** černobílá, tmavé pozadí, tvrdé světlo. Všichni ji mají ve stejném stylu. Uvidíš ji u kouče a po nové instalaci i na ploše iPhonu.
- **Cviky s tebou:** zapni „Ukázky cviků s mojí podobou“ a každý cvik se po první zapsané sérii nakreslí s tebou v obou polohách. Funguje to i na cvik, který aplikace nezná.
- **Bez fotky to jde taky:** pak uvidíš kreslené ilustrace.

![Selfie, mog ikona a dřep s podobou stejného člověka](docs/obrazky/mog.png)

*Selfie vygenerovala AI, ikonu a dřep z ní vytvořilo stejné zadání, jaké používá aplikace.*

## Co ještě umí

![Nastavení: klíče, mog ikona a cviky](docs/obrazky/nastaveni.png)

- **Jídlo:** text, hlas nebo fotka. Kouč odhadne kalorie a bílkoviny, ukáže rozmezí a navrhne, co sníst dál.
- **Plán na míru:** zvolíš posilovnu, jednoručky nebo vlastní váhu a počet dnů v týdnu. Každý cvik jde vyměnit.
- **75 cviků** s návodem, 71 z nich s obrázkem obou poloh.
- **Zápis na ťuknutí:** série, pauza, další série. Aplikace si pamatuje, cos dal minule, a hlídá rekordy.

## Jaký klíč potřebuješ

| | jen OpenAI | jen Anthropic | oba |
| --- | --- | --- | --- |
| zápis textem a fotkou | ano | ano | ano |
| hlasové zprávy | ano | ne | ano |
| mog ikona a cviky s tebou | ano | ne | ano |
| hledání jídla na webu, drobné písmo z etiket | ne | ano | ano |

Když chceš jen jeden, vezmi OpenAI. Bez něj nebude ikona.

**Máš ChatGPT Pro nebo Business? Claude Max, Ultra nebo Team? Pak už máš měsíční kredit na API v předplatném**, od 100 USD u osobních plánů. Musíš si ho jen vyzvednout. Postup krok za krokem je v [docs/klice.md](docs/klice.md).

Bez předplatného platíš podle spotřeby. V mém testu vyšla ikona asi na 0,06 USD a jeden cvik s tebou asi na 0,03 USD.

## Co si připrav

- Mac s [Node.js](https://nodejs.org), [Bunem](https://bun.sh), [Rustem](https://rustup.rs) a Xcode
- iPhone s iOS 26 nebo novějším
- účet [Cloudflare](https://dash.cloudflare.com/sign-up) se zapnutým úložištěm R2
- API klíč, viz [docs/klice.md](docs/klice.md)
- Apple ID. Bezplatný podpis vydrží 7 dní, pak aplikaci nainstaluješ znovu. Data zůstanou.

## Jak to spustit

1. Nasaď server podle [docs/server.md](docs/server.md). Dostaneš jeho adresu a token.
2. Nainstaluj aplikaci podle [docs/aplikace.md](docs/aplikace.md).
3. Otevři ji a vlož adresu a token. Cíle, klíče, ikonu a cviky s tebou projde sama.

Chceš se nejdřív jen podívat? [V prohlížeči](docs/aplikace.md#vyzkoušení-v-prohlížeči) běží i bez serveru a bez klíčů.

## Dobré vědět

- Server je pro jednoho člověka. Kdo má token, vidí všechno, tak ho nikomu nedávej.
- Text, hlas a fotky zpracovává OpenAI nebo Anthropic, podle toho, čí klíč používáš. Selfie server po vytvoření ikony smaže.
- Den začíná v 9:00 pražského času, takže jídlo ve dvě ráno patří k předchozímu dni.
- Kalorické tabulky a Rohlík se můžou změnit a napojení pak přestane fungovat.

## Co je kde

| Složka | Obsah |
| --- | --- |
| `app/` | aplikace v [Expo Exact](https://github.com/expo/exact) |
| `server/` | Cloudflare Worker, databáze a kouč |
| `spec/` | smlouva mezi aplikací a serverem, pravidla hry, cviky |
| `data/` | recepty, které kouč zná |
| `testy-app/` | testy knihoven aplikace |
| `ios-podpis/` | instalace do iPhonu |
| `zdravi/` | import dat z Apple Zdraví na Macu |

## Chceš něco přidat

Pošli pull request. Co má splňovat, je v [CONTRIBUTING.md](CONTRIBUTING.md). Dobré nápady si vezmu i do svojí aplikace.

[MIT](LICENSE) · [Použité obrázky a knihovny](THIRD_PARTY.md)
