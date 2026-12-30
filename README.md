# MOG OPS

Česká iPhone aplikace na jídlo a posilování s AI koučem. Napíšeš, namluvíš nebo vyfotíš, co jsi snědl nebo odcvičil, a kouč to zapíše. Běží na tvém vlastním serveru a s tvým vlastním API klíčem.

*English: a self-hosted food and lifting tracker for iPhone with an AI coach. You bring your own Cloudflare account and your own OpenAI or Anthropic key. The app and the coach speak Czech only.*

![Nastavení: klíče, mog ikona a cviky](docs/obrazky/nastaveni.png)

## Co umí

- **Jídlo**: zápis textem, hlasem nebo fotkou, odhad kalorií a živin s rozmezím, denní cíle a návrh, co sníst dál.
- **Trénink**: plán A/B/C podle vybavení a počtu dnů, zápis sérií ťuknutím nebo větou, osobní rekordy.
- **Vlastní AI klíč**: v aplikaci vložíš klíč OpenAI, Anthropic, nebo oba. Server ho ověří a uloží zašifrovaný.
- **Mog ikona**: z tvojí fotky vznikne portrét pro kouče a při instalaci i pro ikonu na ploše. Když chceš, kreslí se s tvojí podobou i ukázky cviků.
- **Cviky**: 75 cviků s návodem, 71 z nich s ilustrací obou poloh. V nastavení každý vyměníš, přidáš nebo mu změníš série.

## Co potřebuješ

- Mac s [Node.js](https://nodejs.org), [Bunem](https://bun.sh), [Rustem](https://rustup.rs) a Xcode
- iPhone s iOS 26 nebo novějším
- účet [Cloudflare](https://dash.cloudflare.com/sign-up) se zapnutým úložištěm R2
- klíč [OpenAI](https://platform.openai.com/api-keys) nebo [Anthropic](https://console.anthropic.com/settings/keys)
- Apple ID. Bezplatný podpis vydrží 7 dní, pak aplikaci nainstaluješ znovu. Data zůstanou.

## Zprovoznění

1. Nasaď server podle [docs/server.md](docs/server.md). Dostaneš jeho adresu a token.
2. Nainstaluj aplikaci podle [docs/aplikace.md](docs/aplikace.md).
3. Při prvním spuštění vlož adresu a token. Aplikace tě pak provede cíli, klíči, ikonou a cviky.

Aplikaci si můžeš prohlédnout i bez serveru a bez klíčů v prohlížeči, viz [docs/aplikace.md](docs/aplikace.md#vyzkoušení-v-prohlížeči).

## Který klíč zvolit

| | jen OpenAI | jen Anthropic | oba |
| --- | --- | --- | --- |
| zápis textem a fotkou | ano | ano | ano |
| hlasové zprávy | ano | ne | ano |
| mog ikona a obrázky cviků | ano | ne | ano |
| hledání jídel na webu, čtení drobného písma z etiket | ne | ano | ano |

Za používání platíš přímo poskytovateli. Nejdražší jsou obrázky: ikona je jedno generování, každý cvik s tvojí podobou další. Nastav si u poskytovatele měsíční limit.

## Soukromí

- Server je tvůj a má jednoho uživatele. Kdo zná token, vidí všechno, takže ho nikomu nedávej.
- Text, hlas a fotky jdou k poskytovateli AI, jehož klíč používáš. Názvy potravin jdou i do Kalorických tabulek, když je kouč hledá.
- Fotka pro mog ikonu jde do OpenAI. Tvůj server ji po dokončení smaže, ikonu si nechá. Nahrávej jen sebe a jen když ti je aspoň 18.
- Kroky a aktivitu z Apple Zdraví aplikace čte a ukazuje jen v telefonu.

## Omezení

- Aplikace počítá logický den od 9:00 do 9:00 v pražském čase.
- Kalorické tabulky a Rohlík jsou cizí služby. Projekt s nimi není nijak spojený a napojení může přestat fungovat. Než ho zapneš, přečti si jejich podmínky.
- Kalorie jsou odhad. Aplikace nenahrazuje lékaře ani nutričního terapeuta.

## Co je kde

| Složka | Obsah |
| --- | --- |
| `app/` | aplikace v [Expo Exact](https://github.com/expo/exact) |
| `server/` | Cloudflare Worker, Durable Object a kouč na knihovně Pi |
| `spec/` | smlouva mezi aplikací a serverem, pravidla hry a cviky |
| `data/` | recepty, které kouč zná |
| `testy-app/` | testy knihoven aplikace |
| `ios-podpis/` | instalace do iPhonu |
| `zdravi/` | samostatný import exportu z Apple Zdraví na Macu |

## Licence

[MIT](LICENSE). Ilustrace cviků a knihovny třetích stran mají vlastní licence, viz [THIRD_PARTY.md](THIRD_PARTY.md).
