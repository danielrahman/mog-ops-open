# Server

Server je Cloudflare Worker s jedním Durable Objectem (databáze) a úložištěm R2 (fotky a hlasovky). Slouží jednomu člověku.

## Nasazení

R2 musí být na účtu Cloudflare zapnuté: v administraci otevři R2 a potvrď aktivaci. Pak ve složce `server/`:

```sh
npm ci
npx wrangler login
npx wrangler r2 bucket create mog-ops-media
npm run dev-vars
npm run deploy
```

`npm run dev-vars` vyrobí náhodný token a uloží ho do `server/.dev.vars`. Git ten soubor nebere. `npm run deploy` nahraje server i s tokenem a vypíše jeho adresu, `https://mog-ops.<účet>.workers.dev`.

Token zkopíruješ do schránky, aniž by se ukázal na obrazovce:

```sh
sed -n 's/^MOG_TOKEN=//p' .dev.vars | tr -d '\n' | pbcopy
```

Kontrola, že server běží:

```sh
curl https://mog-ops.<účet>.workers.dev/v1/health
```

## API klíče

Kde klíč vzít a jak si vyzvednout kredit z předplatného, je v [klice.md](klice.md). Vložíš ho v aplikaci. Server ho bezplatným dotazem ověří u poskytovatele, zašifruje a uloží. Aplikace pak vidí jen poslední čtyři znaky.

Šifruje se tokenem serveru. Když token změníš (`npm run dev-vars -- --rotate` a `npm run deploy`), vlož klíče i token do aplikace znovu.

Klíče můžeš dát i přímo na server jako tajné hodnoty `OPENAI_API_KEY` a `ANTHROPIC_API_KEY`:

```sh
npx wrangler secret put OPENAI_API_KEY
```

Klíč zadaný v aplikaci má přednost.

## Aktualizace

```sh
git pull
npm ci
npm run deploy
```

Data zůstanou. Vrátit předchozí verzi jde přes `npx wrangler rollback`.

## Místní běh a testy

```sh
npm run dev          # http://127.0.0.1:8787
npm run typecheck
npm test             # falešné modely, nic nestojí
npm run test:live    # skutečné modely, platí se z tvého klíče
```

`test:live` potřebuje klíče v `.dev.vars`. Zapíšeš je tak, že před `npm run dev-vars` nastavíš proměnné `OPENAI_API_KEY` a `ANTHROPIC_API_KEY`.

## Volitelné

**Rohlík.** Kouč umí číst doručené nákupy a navrhovat jídlo z toho, co máš doma. Přihlášení proběhne v prohlížeči na stránce Rohlíku:

```sh
MOG_URL=https://mog-ops.<účet>.workers.dev npm run rohlik
```

Server nákupy jen čte. Košík ani objednávky nemění.

**Export dne** jako Markdown do složky `denik/`:

```sh
MOG_URL=https://mog-ops.<účet>.workers.dev npm run export-denik -- 2026-12-14
```

**Přepis hlasu přes Workers AI** místo OpenAI. Do `wrangler.jsonc` přidej `"ai": { "binding": "AI" }` a v nastavení přepni přepis na `workers-ai`. Cloudflare si ho účtuje podle spotřeby. V tomhle projektu není otestovaný proti skutečné službě.

## Smazání

```sh
npx wrangler delete
npx wrangler r2 bucket delete mog-ops-media
```

První příkaz smaže server i databázi. Úložiště musí být před smazáním prázdné.
