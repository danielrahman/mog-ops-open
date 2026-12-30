# Chat

Obecné části konverzace bez dat a bez karet aplikace. Složka na zbytku aplikace nezávisí, jde ji zkopírovat i do jiné aplikace v Exactu.

## Co je uvnitř

| Soubor | Obsah |
| --- | --- |
| `thread.contract` | `ChatThread` a `ChatTurn`: seznam, všechno posouvání, tlačítko na konec |
| `bubbles.contract` | `ChatQuestion`, `ChatReply`, `ChatWorking`, `ChatNotice` (důvod odmítnutí, zkusit znovu, zahodit) |
| `composer.contract` | `ChatComposer`: pole, fotky, diktování, chyba přepisu |
| `turns.ts` | `turnsOf` skládá zprávy do dotazů s odpovědí, `settled` schová nedopsané značky Markdownu |

## Zapojení

```contract
ChatThread(id="transcript", last=last, count=turns.length, sent=sentKey, jumpLabel="Na konec konverzace")
  for t in turns key=t.key
    ChatTurn(turn=t.key)
      ChatQuestion(text=t.question, id=`text-${t.key}`)
      ChatReply(text=t.answer, markdown=true, id=`answer-${t.key}`)
      if t.key == last
        ChatWorking(label=working)
```

1. **Jeden řádek seznamu je dotaz a všechno, co na něj odpovídá.** Přímo v `ChatThread` je jen jeden `for`. Rozepsaná odpověď patří do stejného řádku jako její dotaz.
2. **Klíč se nesmí změnit**, když odeslanou zprávu nahradí uložená. Tady je to `requestId`, který vzniká v telefonu.
3. **`sent`** je klíč zprávy odeslané odsud. Nastav ho hned po odeslání, vlákno se posune, jakmile řádek existuje.
4. **`ChatWorking` piš do posledního dotazu vždycky**, i s `""`. Drží si výšku, takže konec odpovědi nic neposune.
5. Karta, která se rozbaluje, si vezme `inject chatHold: action` a zavolá ho před rozbalením. Jinak u konce konverzace uhne pod prstem.
6. Pole `textarea` má id `field-<id>`.

Aplikace dodává vlastní karty, avatar, texty, koncept, fotky a nahrávání. V základu nejsou žádná data.

Barvy jsou tokeny v `app.forma` aplikace: `chat.me`, `chat.me.ink`, `chat.reply`, `chat.ink`, `chat.soft`, `chat.line`, `chat.working`, `chat.action`, `chat.on.action`, `chat.danger`. Chybějící token zastaví sestavení.

## Jak se vlákno chová

- Odeslaný dotaz vyjede jednou nahoru a pod ním zůstane místo o výšce okna. Odpověď se píše do něj a pohled se nehne.
- Kdo čte výš, zůstane na místě. Tlačítko na konec se ukáže, když pod okrajem zbývá víc než 40 px textu.
- Po stisku tlačítka, nebo když čtenář na konec dojede sám, se konec zase sleduje, dokud neposune nahoru.
- Cizí nový dotaz (jiné zařízení) se chová jako vlastní, jen když je čtenář na konci.
- Místo má výšku největšího okna při dané šířce. Klávesnice ho nezmenší, takže po jejím zavření text stojí.
