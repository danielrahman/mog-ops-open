# Testy knihoven aplikace

Webové testy v `app/app.test.contract` neumí vybrat fotku ani nahrát hlasovku. Frontu zpráv (`app/lib/outbox.ts`) proto testuje `outbox.test.ts` přímo v Bunu, s pamětí místo disku a s falešným `fetch`:

- fotka s hlasovkou nahraje oba soubory a pošle jednu zprávu s oběma `mediaIds`, nejdřív fotku,
- fotka bez hlasovky pošle jedno `mediaId` a žádné `durationMs`,
- hlasovku jde přiložit jen k fotce,
- když signál vypadne mezi soubory, další kolo nahraje jen hlasovku,
- přenos na pozadí nese oba soubory a jeho konec pustí zprávu dál, neúspěšný přenos nechá oba soubory jít znovu,
- smazaná zpráva smaže fotku i hlasovku.

```sh
./testy-app/spust.sh
```

Chat (`app/chat`) má vlastní testy: `chat.test.ts` tady a `app/chat.test.contract` na webu i v simulátoru. Zkušební server umí `MOCK_HISTORY=<počet>` pro dlouhou historii a řídí odpověď podle začátku zprávy: „Dlouze“ píše 24 vět, „Krátce“ jednu, „Odmítni“ vrátí 422. Zpráva s „pomalý signál“ dorazí se zpožděním 800 ms.
