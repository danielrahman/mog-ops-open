# Tvoje data a AI

Všechno leží v databázi a úložišti na tvém účtu Cloudflare. Tady jsou dva způsoby, jak s tím pracovat mimo aplikaci.

## Stáhnout jako text

Každý den je jeden soubor Markdown: jídla po položkách, tréninky po sériích, váha a mise.

```sh
cd server
export MOG_URL=https://mog-ops.<účet>.workers.dev
read -s MOG_TOKEN && export MOG_TOKEN   # vlož token a potvrď Enterem

npm run export-denik -- 2026-12-14              # jeden den
npm run export-denik -- 2026-12-01 2026-12-31   # od prvního dne do druhého
```

Soubory najdeš ve složce `denik/mog-ops/`. Git ji ignoruje, takže se deník nedostane na GitHub. Když soubor upravíš, další export ho nepřepíše.

Složku pak otevři v Claude Code nebo Codexu, případně soubory nahraj do ChatGPT nebo Claude. Například:

- „Projdi poslední měsíc. Proč se mi nehýbe bench?“
- „Ve které dny mi chybí bílkoviny a co jsem ten den jedl?“
- „Sestav mi jídelníček z toho, co opravdu jím.“
- „Udělej graf příjmu a váhy po týdnech.“

Fotky, hlasovky a rozhovor s koučem v exportu nejsou. Dostaneš se k nim přes API.

## Připojit AI přímo na server

Server má obyčejné API s adresou a tokenem. AI, která umí spouštět příkazy, si vystačí s popisem ve [spec/API.md](../spec/API.md). Token jí dej jako proměnnou prostředí `MOG_TOKEN`, ne do rozhovoru.

> Přečti si spec/API.md. Server je v proměnné MOG_URL a token v MOG_TOKEN. Podívej se na moje poslední tréninky a navrhni, co změnit v plánu. Nic neměň, dokud to neodsouhlasím.

Přes API může i zapisovat: poslat zprávu koučovi, přidat sérii nebo změnit plán.

Token otevírá všechno, čtení i zápis. Služba, které data nebo token dáš, je uvidí.
