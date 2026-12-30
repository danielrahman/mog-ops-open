# Apple Zdraví na Macu

Aplikace čte z HealthKitu denní kroky, vzdálenost při chůzi a běhu a aktivní energii. Progres ukazuje místní kalendářní dny. Kopie v mezipaměti telefonu se dá obnovit ze Zdraví. Není to trvalá záloha.

## Celý export

Ve Zdraví na iPhonu otevři profil a zvol Exportovat všechna zdravotní data. ZIP pošli přes AirDrop na Mac. Příkaz spusť z kořene projektu se skutečnou cestou k ZIPu.

```sh
python3 zdravi/import_health.py "$HOME/Downloads/export.zip"
```

Data se ukládají do `~/Library/Application Support/MOG OPS/Health/` mimo Git. Přístup k novým souborům má jen vlastník. Nejsou samostatně šifrované. Neposílej ZIP, databázi ani jejich obsah do veřejného úložiště. Import předlohu ze Stažených nemaže.

- `current/original.zip` je celý nezměněný export včetně příloh. Podle obsahu může zahrnovat i citlivá data jako trasy s GPS.
- `current/health.sqlite` obsahuje v tabulce `records` jeden řádek na přímý prvek HealthData. Atributy jsou v JSON v `attributes`, vnořené prvky v XML v `children`. Pohled `inventory` ukazuje rozsah podle typu a jednotky. Tabulka `files` je seznam příloh i hlavního XML. Samotné GPX, EKG a další soubory zůstávají uvnitř ZIPu.
- `current/summary.json` obsahuje kontrolní otisk, počty a časový rozsah. Stejný ZIP se podruhé nepřidá. Nový export je samostatný snímek, předchozí zůstává. `current` ukazuje na poslední úspěšně načtený export.

```sh
sqlite3 -readonly "$HOME/Library/Application Support/MOG OPS/Health/current/health.sqlite" \
  "SELECT type,unit,samples,first_at,last_at FROM inventory ORDER BY samples DESC LIMIT 20"
```

Pro analýzu rozlišuj časová pásma, jednotky a zdroje. Měření z hodinek a telefonu se mohou překrývat. Prostý součet surových kroků nebo všech fází spánku může být chybný. Ověř počty proti denním součtům HealthKitu. Chybějící den není nula.
