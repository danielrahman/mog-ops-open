# MOG OPS

**Aplikace na jídlo a posilování s AI koučem. Ty mogguješ, on zapisuje.**

<p align="center">
<img src="docs/obrazky/dnes.png" width="172" alt="Dnes: kolik zbývá kalorií a živin, jídla a návrh na zbytek dne">
<img src="docs/obrazky/kouc.png" width="172" alt="Kouč: hlasovka o tréninku a napsané jídlo, obojí zapsané">
<img src="docs/obrazky/fitko.png" width="172" alt="Fitko: rumunský mrtvý tah kreslený s podobou uživatele">
<img src="docs/obrazky/progres.png" width="172" alt="Progres: síla po cvicích a vývoj váhy">
</p>

<p align="center"><em>V aplikaci jsem já, čísla jsou ukázková.</em></p>

Napíšeš „kotleta a velký Birell“ a jídlo je zapsané. Vyfotíš talíř nebo nadiktuješ sérii a platí to samé.

## Data jsou tvoje

Na tomhle mi záleží nejvíc. Jídla, tréninky, váha i fotky leží na tvém serveru a dostane se k nim jen ten, kdo má tvůj token.

**Pracuj s nimi v jakékoli AI.** Stáhneš si je jako obyčejný text a zeptáš se, na co chceš:

> Projdi poslední měsíc. Proč se mi nehýbe bench?

> Sestav mi jídelníček z toho, co opravdu jím.

Nebo AI připojíš přímo na svůj server, aby četla i zapisovala. Postup je v [docs/data.md](docs/data.md).

## Nahraješ selfie, dostaneš mog ikonu

![Dvě mog ikony na ploše iPhonu](docs/obrazky/ikony.png)

*Vlevo jsem já, vpravo člověk, kterého vymyslela AI.*

Stejně se nakreslí i cviky, které trénuješ. Bez fotky uvidíš kreslené ilustrace.

![Selfie, mog ikona a dřep s podobou stejného člověka](docs/obrazky/mog.png)

## Co ještě umí

- **Jídlo:** odhadne kalorie a živiny, restauraci nebo výrobek dohledá na webu a přečte i etiketu.
- **Trénink:** 876 cviků s českým návodem, 691 z nich s obrázkem. Plán na míru, zápis na ťuknutí, pauzy a rekordy.
- **Kouč:** poradí, co sníst dál a kolik si příště naložit. Plán, denní cíl i připomínky změníš tím, že mu napíšeš.
- **Denní cíl:** po dvou až třech týdnech ho přepočítá podle toho, co opravdu jíš a vážíš. O změně rozhoduješ ty.

## Jak to spustit

Potřebuješ Mac s [Node.js](https://nodejs.org), [Bunem](https://bun.sh), [Rustem](https://rustup.rs) a Xcode, iPhone s iOS 26, Apple ID a účet [Cloudflare](https://dash.cloudflare.com/sign-up) se zapnutým úložištěm R2.

1. Pořiď si [API klíč](docs/klice.md). **OpenAI stačí na všechno.** S Anthropicem kouč funguje taky, jen bez hlasovek a mog ikony.
2. Nasaď server podle [docs/server.md](docs/server.md). Dostaneš adresu a token.
3. Nainstaluj aplikaci podle [docs/aplikace.md](docs/aplikace.md) a vlož je do ní. Zbytkem tě provede.

**Máš ChatGPT Pro nebo Business? Claude Max, Ultra nebo Team?** V předplatném máš měsíční kredit na API, jen si ho musíš [vyzvednout](docs/klice.md).

Nejdřív se chceš podívat? [V prohlížeči](docs/aplikace.md#vyzkoušení-v-prohlížeči) běží i bez serveru a klíčů.

## Dobré vědět

- Text, hlas a fotky zpracovává OpenAI nebo Anthropic, podle toho, čí klíč používáš. Selfie server po vytvoření ikony smaže.
- Token nikomu nedávej. Kdo ho má, vidí všechno.
- S bezplatným Apple ID se aplikace instaluje každých 7 dní znovu. Data zůstanou.
- Den začíná o půlnoci. Když jíš i v noci, napiš kouči jinou hodinu, třeba 4:00. Noční jídlo pak patří k předchozímu dni.

## Chceš něco přidat

Pošli pull request podle [CONTRIBUTING.md](CONTRIBUTING.md). Dobré nápady si vezmu i do svojí aplikace.

[MIT](LICENSE) · [Použité obrázky a knihovny](THIRD_PARTY.md)
