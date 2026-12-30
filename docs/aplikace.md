# Aplikace

Příkazy spouštěj z kořene projektu. `./exact-local` při prvním spuštění stáhne Expo Exact ve verzi, se kterou aplikace vznikla, a nainstaluje závislosti. První sestavení kompiluje Rust a trvá i desítky minut.

## Příprava

```sh
./exact-local setup --check
```

`setup --check` vypíše, co na Macu chybí. Pro sestavení do iPhonu přidej `--platform ios --device`.

## Vyzkoušení v prohlížeči

Ve složce `app/` běží zkušební server s vymyšlenými daty:

```sh
(cd app && bun mock/server.ts)
```

V druhém okně spusť aplikaci:

```sh
API_BASE_URL=http://127.0.0.1:8787 ./exact-local web
```

Do pole pro token napiš `mog-new`, uvidíš první nastavení. Token `mog-dev` otevře aplikaci s vyplněným dnem.

## Instalace do iPhonu

1. V Xcode se přihlas svým Apple ID (Settings, Accounts). Stačí bezplatný Personal Team.
2. V iPhonu zapni vývojářský režim a připoj ho kabelem.
3. Zkopíruj `ios-podpis/nastaveni.example.env` do `ios-podpis/nastaveni.env` a vyplň ho. `BUNDLE_ID` musí být jedinečné, Apple cizí ID nepodepíše.
4. Spusť `./ios-podpis/instaluj.sh`.

Bezplatný podpis platí 7 dní. Potom skript spusť znovu, data zůstanou.

Aplikace žádá o přístup k Apple Zdraví kvůli krokům a aktivitě. Funguje i bez něj.

## Mog ikona na ploše

iOS nedovolí aplikaci stáhnout si novou ikonu ze serveru, ikona musí být uvnitř sestavení. Vytvoř ji proto v aplikaci (Mozek, Mog ikona) a pak znovu spusť `./ios-podpis/instaluj.sh`. Skript ji stáhne ze serveru a dá na plochu. Token k tomu vezme z `server/.dev.vars` nebo z proměnné `MOG_TOKEN`.

U kouče v aplikaci se nová ikona ukáže hned, bez instalace.

## Testy

```sh
./testy-app/spust.sh
./exact-local test web app.test.contract
```

Obrazovky mají testy v souborech `app/*.test.contract`.

## Jiný jazyk

Texty jsou česky v souborech `app/*.contract` a v pokynech kouče v `server/src/agent.ts`. Překlad zatím není připravený.
