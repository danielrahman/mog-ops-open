# Jak přispět

Oprava, nový cvik, lepší kouč, cokoli. Malou věc rovnou pošli jako pull request. U velké nejdřív založ issue, ať se domluvíme, než na ní strávíš čas.

*English: issues and pull requests in English are fine. The app itself speaks Czech.*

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

## Než to pošleš

```sh
(cd server && npm ci && npm run typecheck && npm test)
./testy-app/spust.sh
```

Měníš obrazovky? Spusť i testy aplikace a přilož snímek:

```sh
./exact-local test web app.test.contract nastaveni.test.contract
```

GitHub spustí testy serveru a knihoven sám. Testy obrazovek pouštíme ručně. Placené modely nevolá nic z toho.

## Aby se to dalo použít

- **Jeden pull request, jedna věc.** Napiš, co řeší a jak jsi to vyzkoušel.
- **Oprava má test**, který bez ní spadne.
- **Starší aplikace musí fungovat dál.** Server se aktualizuje dřív než aplikace v telefonu. Do odpovědí ve `spec/` pole přidávej, stávající nemaž a nepřejmenovávej.
- **Data musí přežít.** Se změnou databáze si musí poradit i server, který už běží a má v sobě deník.
- **Žádné klíče ani osobní data** v kódu, testech a snímcích.
- **Měníš pokyny kouče nebo obrázky?** Testy to neověří. Napiš, jestli jsi to zkusil se skutečným modelem, a přilož ukázku před a po.
- **Nová knihovna nebo služba** potřebuje důvod. Napiš, jaká data kam posílá.

Bezpečnostní chybu pošli přes [soukromé hlášení](https://github.com/danielrahman/mog-ops-open/security/advisories/new), ne do veřejného issue.
