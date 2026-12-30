# Ilustrace cviků

Ilustrace cviků vytvořil Apoorv Darshan pro Fud AI (iOS 9.2.0). Licence MIT je přiložená v LICENSE.txt.

- [Autorství](https://github.com/apoorvdarshan/fud-ai/blob/ios-v9.2.0/ASSET_CREDITS.md)
- [Snímky a manifest](https://github.com/apoorvdarshan/fud-ai/tree/ios-v9.2.0/shared/workout-vectors)

Používáme dvojice `<id>_male_v2_0.png` a `<id>_male_v2_2.png`. U Chin-Up je druhá poloha ze snímku 3, protože na snímku 2 chybí hrazda. Před ořezem a zmenšením na průhledné plátno 256 × 224 px byly ověřeny SHA-256 prefixy podle `maleFrameDigests` v manifestu. První snímek je i náhled, druhý má v aplikaci příponu `-2.png`.

Většina souborů má jméno podle ID v manifestu. Původní kratší názvy v aplikaci odpovídají těmto sadám.

| Název | ID v sadě |
| --- | --- |
| Barbell_Bench_Press | Barbell_Bench_Press_-_Medium_Grip |
| kladka-t | Wide-Grip_Lat_Pulldown |
| sikma-t | Incline_Dumbbell_Press |
| rdl-t | Romanian_Deadlift |
| ramena-t | Machine_Shoulder_Military_Press |
| zadni-t | Reverse_Machine_Flyes |
| vypony-t | Standing_Calf_Raises |

U rumunského tahu je na ilustraci osa, zatímco plán počítá s jednoručkami. Rozdíl uvádí návod. GHD Sit-up, Machine Lateral Raise, Assisted Pull-up na stroji a Hanging Knee Raise mají jen textovou techniku. Decline_Crunch patří výhradně zkracovačkám na šikmé lavici.
