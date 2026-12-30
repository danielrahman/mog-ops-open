# Výchozí ikona

Bílé M na fialové je v `ikona.html`. Do PNG ho vykreslí Chrome, z kořene projektu:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --force-device-scale-factor=1 --window-size=1024,1024 \
  --screenshot="$PWD/app/assets/icon/mog-1024.png" "file://$PWD/design/ikona/ikona.html"
```

Vlastní mog ikonu dá na plochu `ios-podpis/instaluj.sh`, viz [docs/aplikace.md](../../docs/aplikace.md#mog-ikona-na-ploše).
