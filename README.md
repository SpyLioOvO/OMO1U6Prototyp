# Ordinace MedPoint – Online rezervační systém

Prototyp webové aplikace pro online rezervaci termínů v ordinaci, automatickou správu kartotéky pacientů a triáž nestandardních žádostí pro sestru.

## Spuštění aplikace

1. **Instalace závislostí:**
   ```bash
   npm install
   ```

2. **Spuštění vývojového serveru:**
   ```bash
   npm run dev
   ```

3. Otevřete v prohlížeči lokální adresu zobrazenou v terminálu (obvykle `http://localhost:5173`).

## Hlavní funkce

* **Rezervační portál pro pacienty:** Výběr volného dne a času, automatická validace formuláře se zvýrazněním chybných polí a okamžitá nabídka náhradních termínů, pokud se zvolený slot mezitím obsadí.
* **Automatická triáž a kartotéka:** Automatické vyhledání či registrace pacienta a směrování žádostí podle pravidel (standardní prohlídky se schválí automaticky, výjimky přechází k sestře).
* **Rozhraní sestry:** Fronta výjimek k posouzení s předvyplněnými údaji, důvodem výjimky, schválením či zamítnutím jedním kliknutím, přehledem kalendáře a logem notifikací.