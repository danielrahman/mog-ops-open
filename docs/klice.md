# API klíče

Stačí jeden klíč. Vložíš ho v prvním nastavení, později v Mozku.

- **OpenAI** umí všechno.
- **Anthropic** zvládne kouče, hledání jídla na webu i čtení etiket. Hlasové zprávy, mog ikona a cviky s tebou s ním nefungují.
- **Oba:** kouči můžeš v Mozku kdykoli přepnout model.

## Máš předplatné? Vyzvedni si kredit

Vyšší předplatná mají v ceně měsíční kredit na API. Sám se nezapne, musíš si ho vyzvednout. Kartu k němu přidávat nemusíš.

| Předplatné | Kredit za měsíc |
| --- | --- |
| ChatGPT Pro | 100, 200 nebo 500 USD podle varianty |
| ChatGPT Business | 20 USD za místo Standard, 100 USD za Premium, nejvýš 500 USD |
| Claude Max | 100 USD |
| Claude Ultra | 200 USD |
| Claude Team | 20 USD za místo Standard, 100 USD za Premium, nejvýš 500 USD |

ChatGPT Plus a Claude Pro ho nemají. Předplatné musí běžet aspoň 7 dní. Nevyužitý kredit na konci období propadne.

Stav k 30. 12. 2026. Aktuální podmínky má [OpenAI](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) a [Anthropic](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-and-team-plans).

### OpenAI

1. Přihlas se na [chatgpt.com](https://chatgpt.com/settings/billing) účtem, který předplatné platí, a otevři **Settings → Billing**. U Business otevři fakturaci pracovního prostoru.
2. Najdi kredit na API a spusť vyzvednutí.
3. Vyber organizaci, do které má kredit chodit, a potvrď. Do API platformy se přihlašuj stejným e-mailem.
4. V [Credit grants](https://platform.openai.com/settings/organization/billing/credit-grants) zkontroluj, že dorazil.
5. Ve **stejné organizaci** vytvoř klíč na [platform.openai.com/api-keys](https://platform.openai.com/api-keys). Začíná na `sk-`.

Kredit platí i pro obrázky, takže pokryje i mog ikonu a cviky s tebou.

### Anthropic

1. Na [claude.ai](https://claude.ai/settings/billing) otevři v prohlížeči **Settings → Billing**. U Team je to **Organization settings → Billing**.
2. V části **API credits** zvol **Link organization**.
3. Vyber organizaci v Claude Console, nebo založ novou. Vybírej pečlivě, později ji změní jen podpora.
4. Ve **stejné organizaci** vytvoř klíč na [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys). Začíná na `sk-ant-`.

## Bez předplatného

Na [platform.openai.com](https://platform.openai.com/settings/organization/billing/overview) nebo [platform.claude.com](https://platform.claude.com) si dobij kredit a vytvoř klíč. Platíš jen to, co spotřebuješ.

## Když klíč nefunguje

- **Aplikace ho nezná:** zkopíruj ho celý. Poskytovatel ho ukáže jen jednou, jinak vytvoř nový.
- **Klíč projde, ale kouč neodpovídá:** nejspíš došel kredit, nebo je klíč z jiné organizace, než do které kredit chodí.
- **Nejde jen ikona:** některé účty musí nejdřív ověřit organizaci v nastavení OpenAI.
