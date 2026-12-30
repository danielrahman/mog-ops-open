# MOG OPS

**Appka na jídlo a fitko s AI koučem. Ty mogguješ, on zapisuje.**

Napíšeš „kotleta a velkej Birell“ a máš zapsáno. Vyfotíš talíř, taky zapsáno. Nadiktuješ „kladka 47 a půl, jedenáct, deset, devět, poslední na doraz“ a máš sepsanej trénink. Žádný ťukání gramů do tabulek.

Udělal jsem to pro sebe, teď si to může rozjet každej. Běží to na tvým serveru a na tvým API klíči. Data máš ty, já ne.

*English: a self-hosted food and lifting tracker for iPhone with an AI coach that turns your selfie into your app icon. Bring your own Cloudflare account and your own OpenAI or Anthropic key. The app and the coach speak Czech only. Mog responsibly.*

## Dáš selfie, dostaneš mog ikonu

![Selfie, mog ikona a dřep s podobou stejného člověka](docs/obrazky/mog.png)

*Tenhle týpek neexistuje, vygenerovala ho AI. Ikona a dřep jsou z něj, vyplivla je appka.*

- **Ikona:** studio, komiks nebo 3D figurka. Sedí u kouče a po nový instalaci i na ploše iPhonu.
- **Cviky s tebou:** zapneš „Ukázky cviků s mojí podobou“ a každej cvik se po první zapsaný sérii nakreslí s tebou, obě polohy. Funguje to i na cvik, kterej appka vůbec nezná.
- **Bez ksichtu to jede taky:** nech to vypnutý a máš normální ilustrace zadarmo.

## Co to umí dál

![Nastavení: klíče, mog ikona a cviky](docs/obrazky/nastaveni.png)

- **Jídlo:** text, hlas nebo fotka. Kouč odhadne kalorie a bílkoviny, ukáže rozmezí a navrhne, co sníst dál.
- **Plán na míru:** řekneš posilovna, jednoručky nebo nic, kolikrát týdně, a máš plán. Každej cvik jde vyměnit.
- **75 cviků** s návodem, 71 z nich s obrázkem obou poloh.
- **Zápis na ťuknutí:** série, pauza, další série. Appka si pamatuje, cos dal minule, a hlídá rekordy.
- **Vlastní klíč:** vložíš ho v appce, server ho ověří a uloží zašifrovanej.

## Jakej klíč

| | jen OpenAI | jen Anthropic | oba |
| --- | --- | --- | --- |
| zápis textem a fotkou | jo | jo | jo |
| hlasovky | jo | ne | jo |
| mog ikona a cviky s tebou | jo | ne | jo |
| hledání jídla na webu, drobný písmo z etiket | ne | jo | jo |

Když chceš jen jeden, vem OpenAI. Bez něj nemáš ikonu.

Platíš rovnou jim, podle spotřeby. V mým testu vyšla ikona, jeden cvik a jedna zpráva dohromady asi na 0,15 USD podle odhadu serveru. Každej další cvik s tebou je další placenej obrázek, tak si u nich nastav měsíční limit.

## Co potřebuješ

- Mac s [Node.js](https://nodejs.org), [Bunem](https://bun.sh), [Rustem](https://rustup.rs) a Xcode
- iPhone s iOS 26 a novějším
- účet [Cloudflare](https://dash.cloudflare.com/sign-up) se zapnutým R2
- klíč [OpenAI](https://platform.openai.com/api-keys) nebo [Anthropic](https://console.anthropic.com/settings/keys)
- Apple ID. Bezplatnej podpis drží 7 dní, pak appku nainstaluješ znova. Data zůstanou.

## Jak to rozjet

1. Hoď nahoru server: [docs/server.md](docs/server.md). Vypadne z něj adresa a token.
2. Nainstaluj appku: [docs/aplikace.md](docs/aplikace.md).
3. Otevři ji, vlož adresu a token. Zbytek tě provede sám: cíle, klíče, ksicht, cviky.

Chceš si to jen prohlídnout? [V prohlížeči to jede](docs/aplikace.md#vyzkoušení-v-prohlížeči) i bez serveru a bez klíčů.

## Kam jdou tvoje data

- Server je jen pro jednoho. Kdo má token, vidí všechno, tak ho nikomu nedávej.
- Text, hlas a fotky jdou k tomu, čí klíč používáš. Názvy jídel jdou i do Kalorických tabulek, když v nich kouč hledá.
- Selfie jde do OpenAI. Server ji po dodělání ikony smaže, ikonu si nechá. **Nahrávej jen sebe a jen když ti je 18+.** Moggovat cizím ksichtem je slabý.
- Kroky a aktivita z Apple Zdraví zůstávají v telefonu.

## Na co bacha

- Den začíná v 9:00 pražskýho času. Jídlo ve dvě ráno se tak počítá k předchozímu dni.
- Kalorické tabulky a Rohlík jsou cizí služby. Nemám s nimi nic společnýho a napojení může kdykoli spadnout. Mrkni na jejich podmínky.
- Kalorie jsou odhad. Kouč není doktor ani nutriční terapeut.

## Co je kde

| Složka | Co tam je |
| --- | --- |
| `app/` | appka v [Expo Exact](https://github.com/expo/exact) |
| `server/` | Cloudflare Worker, databáze a kouč |
| `spec/` | domluva mezi appkou a serverem, pravidla hry, cviky |
| `data/` | recepty, který kouč zná |
| `testy-app/` | testy |
| `ios-podpis/` | instalace do iPhonu |
| `zdravi/` | import dat z Apple Zdraví na Macu |

## Licence

[MIT](LICENSE). Ber, předělávej, moggni mě. Obrázky cviků a knihovny mají vlastní licence, jsou v [THIRD_PARTY.md](THIRD_PARTY.md).
