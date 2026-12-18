# Manhwa Hub

Deine Manhwas, Manhuas und Webtoons von allen Seiten an einem Ort: **neue Kapitel automatisch erkannt, alle 10 Minuten geprüft, sortiert nach Genre und deinem Geschmack**, mit einem Telegram-Kanal im Archiv-Stil.

| Teil | Was er macht |
| --- | --- |
| **Web-App** (GitHub Pages, lässt sich aufs Handy installieren) | Bibliothek mit Covern, Genre-Reihen, deine Wertungen, „Weiter ab Kapitel X“, Empfehlungen, Geschmacks-Auswertung |
| **Kapitel-Check** (GitHub Actions, alle 10 Min.) | Holt den Kapitelstand von MangaUpdates und direkt von Flame und Manhuatop und schreibt `data/feed.json` |
| **Telegram** | Ein Beitrag pro Serie, der immer aktuell gehalten wird. Neue Kapitel kommen als Antwort darauf, mit Ton. Dazu ein angepinnter Index nach Genre und ein Bot, dem du Links schickst |

## Woher die Kapitel kommen

| Seite | Quelle |
| --- | --- |
| Flame Comics (`flamecomics.xyz`) | direkt von der Seite, mit Link zum exakten Kapitel |
| Manhuatop (`manhuatop.org`) | direkt von der Seite |
| Asura Scans (`asurascans.com`, früher `asuracomic.net`) | MangaUpdates, Gruppe „Asura“ (die Seite blockt Programme per Cloudflare) |
| MGRead (`mgread.io`) | MangaUpdates (Cloudflare) |
| jede andere Seite | MangaUpdates, alle Gruppen |

Hast du bei einer Serie mehrere Links, zählt das neueste Kapitel aller Quellen.

## Einrichten (einmalig, etwa 10 Minuten)

### 1. Web-App online stellen
1. Repository auf **Public** stellen: *Settings → General → Danger Zone → Change visibility*. GitHub Pages ist nur für öffentliche Repos kostenlos. Sichtbar ist dann deine Leseliste, sonst nichts.
2. *Settings → Pages* öffnen, unter *Build and deployment* bei *Source* „Deploy from a branch“ wählen, Branch `main` und Ordner `/ (root)` einstellen, dann speichern.
3. Nach etwa einer Minute läuft die App unter `https://DEIN-NAME.github.io/manhwa-hub/`. Auf dem Handy installierst du sie über *Teilen → Zum Home-Bildschirm*.

### 2. App mit dem Repo verbinden
1. Auf GitHub unter *Settings → Developer settings → Personal access tokens → Fine-grained tokens* auf *Generate new token* tippen.
2. Bei *Repository access* „Only select repositories“ und dann `manhwa-hub` auswählen.
3. Bei *Permissions* **Contents: Read and write** und **Actions: Read and write** setzen.
4. Den Token in der App unter *Einstellungen* einfügen und auf *Verbindung testen* tippen.

Der Token bleibt nur in deinem Browser gespeichert.

### 3. Telegram (empfohlen)
1. In Telegram **@BotFather** öffnen, `/newbot` senden und den Token kopieren.
2. Einen **privaten Kanal** anlegen, zum Beispiel „Manhwa Hub“. Den Bot als **Admin** hinzufügen, mit den Rechten Beiträge senden, bearbeiten, löschen und anpinnen.
3. Im Repo unter *Settings → Secrets and variables → Actions → New repository secret* das Secret `TELEGRAM_BOT_TOKEN` mit dem Token anlegen.
4. Die IDs holen:
   - Schreib im Kanal `/id`.
   - Schreib außerdem deinem Bot privat `/id`.
   - Spätestens nach 10 Minuten antwortet der Bot mit der jeweiligen ID. Ungeduldig? Unter *Actions → Kapitel-Check → Run workflow* sofort starten.
5. Zwei weitere Secrets anlegen:
   - `TELEGRAM_CHAT_ID`: die Kanal-ID, beginnt mit `-100…`
   - `TELEGRAM_OWNER_ID`: deine eigene User-ID. Nur du darfst dem Bot dann Links schicken und „Gelesen“ drücken.
6. Zum Testen *Actions → Kapitel-Check → Run workflow* öffnen und den Haken „Nur eine Testnachricht“ setzen.

### So sieht der Kanal aus
- **Angepinnter Index:** Neue Kapitel stehen oben, darunter alle Serien nach Genre. Die Genres sind nach deinem Geschmack sortiert, jeder Eintrag verlinkt auf den Serien-Beitrag.
- **Serien-Beitrag:** Cover, Typ, Jahr, Status, „317 gelesen · 320 erschienen (Asura)“, deine Wertung oder die Vorhersage, MangaUpdates-Wertung, Genres als Hashtags (`#Action #Fantasy …`). Dazu Knöpfe für Weiterlesen, die einzelnen Seiten, „Gelesen bis …“ und „+1 gelesen“. Der Beitrag wird still aktualisiert, ohne Ton.
- **Neues Kapitel:** eine Antwort auf den Serien-Beitrag, mit Ton.
- **Bot:** Schick ihm einen Link, zum Beispiel `https://flamecomics.xyz/series/2`, dann landet die Serie in deiner Bibliothek. Ein schon bekannter Titel bekommt den Link als weitere Quelle dazu.

Aktionen über Telegram-Knöpfe und Bot werden beim nächsten Check verarbeitet, also innerhalb von etwa 10 Minuten.

## Geschmack
Bewerte deine Serien von 1 bis 10. Die App merkt sich pro Genre, wie weit du über oder unter deinem Schnitt bewertest. Genres mit wenigen Bewertungen zählen vorsichtiger. Daraus entsteht für jede unbewertete Serie und jede Empfehlung eine Vorhersage „≈ 8.4“. Danach sortiert werden:
- die Genre-Reihen in der Bibliothek,
- der Telegram-Index,
- die Empfehlungen unter *Entdecken*.

Die Empfehlungen stammen aus MangaUpdates, ausgehend von deinen am besten bewerteten Serien.

**Ausgeblendete Genres:** Boys Love (Shounen Ai, Yaoi, BL) und Yuri/Girls Love (Shoujo Ai, Yuri, GL) erscheinen nirgends, weder in Empfehlungen noch in Genre-Listen oder Hashtags. Die Liste lässt sich in den Einstellungen ändern. Hentai, Lolicon und Shotacon werden nie empfohlen.

## Wenn eine Seite umzieht
In der App unter *Einstellungen → Seite umgezogen?* die alte und die neue Domain eintragen. Alle Links werden dann auf einmal umgestellt.

## Grenzen
- GitHub startet geplante Läufe manchmal ein paar Minuten zu spät. Realistisch erfährst du von einem neuen Kapitel nach 10 bis 20 Minuten.
- Bei Asura und MGRead hängt die Erkennung davon ab, dass das Kapitel bei MangaUpdates eingetragen wird. Das passiert meist innerhalb weniger Stunden, oft schneller.
- Für den Weiterlesen-Link zu einem bestimmten Asura-Kapitel nimmt die App das Muster `…/series/NAME/chapter/NUMMER` an. Für MGRead öffnet sie die Serienseite.

## Lokal ausprobieren
```bash
npm start   # App unter http://localhost:8080
npm run update   # einen Kapitel-Check laufen lassen (ohne Telegram, solange keine Secrets gesetzt sind)
```
