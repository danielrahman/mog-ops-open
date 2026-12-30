# Server MOG OPS

Nasazení a příkazy jsou v [docs/server.md](../docs/server.md), smlouva s aplikací ve [spec/API.md](../spec/API.md) a její upřesnění v [CONTRACT-NOTES.md](CONTRACT-NOTES.md).

`src/index.ts` je Worker: ověří token, ukládá média do R2 a zbytek předá Durable Objectu `mog`. Ten je v `src/mog.ts` a drží databázi, frontu zpráv, události pro aplikaci a kouče.

Kalorie, mise, XP a rekordy počítá kód (`src/gamelogic.ts`, `src/views.ts`). Model rozumí zprávě a volá nástroje, čísla dne nesčítá.

| Soubor | Co dělá |
| --- | --- |
| `agent.ts` | pokyny kouče a jeho nástroje |
| `profile.ts` | cíle a plán z nastavení |
| `keys.ts`, `seal.ts` | API klíče a jejich šifrování |
| `icon.ts` | mog ikona |
| `food.ts`, `kt.ts`, `websearch.ts` | recepty, Kalorické tabulky, hledání na webu |
| `photoread.ts` | čtení drobného písma z fotky |
| `stt.ts` | přepis hlasu |
| `mealplan.ts` | návrhy jídel |
| `rohlik*.ts`, `pantry.ts` | nákupy z Rohlíku a domácí zásoby |

Zprávy se zpracovávají po jedné v pořadí, v jakém vznikly v telefonu. Když Cloudflare objekt uprostřed zprávy vypne, po probuzení ji dokončí.
