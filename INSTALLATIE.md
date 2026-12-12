# Bladwijzer — installatie

Bladwijzer is een web-app (PWA) die je op je Android-telefoon installeert als gewone app:
eigen icoon, schermvullend, werkt ook offline voor boeken die je hebt gedownload.

## 1. Google Drive-koppeling aanmaken (eenmalig, ±10 minuten)

Google wil weten welke app jouw Drive mag lezen. Dat regel je zo:

1. Ga naar <https://console.cloud.google.com> en log in met het Google-account waar je boeken staan.
2. Bovenaan: **Project selecteren → Nieuw project**, naam `Bladwijzer`, **Maken**.
3. Menu **API's en services → Bibliotheek** → zoek **Google Drive API** → **Inschakelen**.
4. Menu **Google Auth Platform** (of *OAuth-toestemmingsscherm*) → **Aan de slag**:
   - App-naam `Bladwijzer`, je eigen e-mailadres als ondersteuning en contact.
   - Doelgroep: **Extern**.
   - Bij **Doelgroep → Testgebruikers**: voeg je eigen Gmail-adres toe.
   - De status mag op **Testen** blijven staan; de app is alleen voor jou.
5. **Clients → Client maken**:
   - Type: **Webapplicatie**, naam `Bladwijzer`.
   - **Geautoriseerde JavaScript-bronnen**: het adres waar de app komt te staan, bijv.
     `https://markjaco1973.github.io` (en voor testen op de pc: `http://localhost:8771`).
   - **Maken** → kopieer de **Client-ID** (eindigt op `.apps.googleusercontent.com`).
6. Plak die Client-ID in de app: **tandwiel → Google Client-ID → Opslaan**
   (of zet hem vast in `js/config.js`).

Bij het eerste inloggen meldt Google *"Google heeft deze app niet geverifieerd"*.
Dat klopt: het is je eigen app. Kies **Geavanceerd → Ga naar Bladwijzer**.
De app vraagt alleen **leesrechten**; er wordt nooit iets in je Drive gewijzigd.

## 2. Op je telefoon zetten

1. Open het adres van de app in **Chrome** op je Android-telefoon.
2. Menu **⋮ → App installeren** (of *Toevoegen aan startscherm*).
3. Open Bladwijzer vanaf je startscherm → **Verbind met Google Drive** → kies je boekenmap.

## Gebruik

| Wat | Hoe |
|---|---|
| Bladzijde verder / terug | tik rechts / links, of veeg |
| Menu tonen | tik in het midden |
| Helderheid | veeg op de linkerrand omhoog/omlaag, of *Licht* in het menu |
| Lettergrootte | knijp met twee vingers, of *Opmaak* |
| Regelafstand, marges, lettertype, thema | *Opmaak* |
| Boek offline beschikbaar maken | wolkje naast het boek in de Drive-lijst |
| Van telefoon verwijderen | tab *Op telefoon* → ⋮ → Verwijderen |

Je leespositie wordt automatisch onthouden, per boek.
