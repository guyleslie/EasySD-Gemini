# EasySD tesztkörnyezet PC-re

A teszt a lefordított ATmega328P firmware-t és a PAL C64 gépi kódját futtatja együtt. A program automatikusan kezeli a SEL gombot és a C64 billentyűzetpufferét. Az eredmény a terminálon jelenik meg. A teszt nem fér hozzá fizikai SD-kártyához, COM-porthoz vagy ISP-programozóhoz.

## Indítás

A projekt gyökérkönyvtárából futtasd. A [szokásos fordítóeszközök](../../README.md#prerequisites) mellett Node.js 22 vagy 24 és a VICE C64 ROM-fájljai szükségesek. A két CPU-emulátort az első parancs telepíti a projekt mappájába.

```powershell
npm.cmd ci --prefix Tools/harness --ignore-scripts
python Tools/build.py harness
```

A program a PATH-ban szereplő VICE `bin` könyvtár mellett keresi a `C64` mappát. Más elrendezésnél a következő módon adhatod meg a helyét.

```powershell
$env:C64_ROMS = 'C:\VICE\C64'
python Tools/build.py harness --debug --trace --scenario all
```

A mappában a `kernal-901227-03.bin`, `basic-901226-01.bin` és `chargen-901225-01.bin` fájlok szükségesek. A projekt ezeket nem tartalmazza.

## Fejlesztés közben

A `harness` cél újrafordítja a menüt, a ROML betöltőt, a beépített hibaképernyőt, a pluginokat és a Nano firmware-t. A teszt HEX-fájlja az `EasySD/build/harness/` mappába kerül, az ISP feltöltési csomag változatlan marad. A `--debug` a firmware soros naplózását kapcsolja be. A `--trace` megjeleníti a szimulált időt, a SEL és RESET eseményeket, a fontosabb C64 programcímeket, a küldött parancsbájtokat és az elérhető UART-naplót. Debug firmware-nél a D0 TRACE impulzuscsoportjait is (`TRACE n`). Ilyenkor a teszt ellenőrzi, hogy az első menü 1, 2, 3, 4, 5, a pluginból SEL-lel visszatöltött menü 2, 3, 4, 5, a lejátszás közbeni C64-reset pedig 9 jelzést adott.

| `--scenario` | Ellenőrzés |
|---|---|
| `normal` | Indulás BASIC-be, 5 ms-os gombimpulzus kiszűrése, rövid SEL, menüátvitel, IO2 kommunikáció, 23 fájl rendezése, memóriakijelzés, lapozás oda-vissza, PRG futtatása és hosszú SEL után újra BASIC. Ez az alapértelmezés. |
| `late-card` | A kártya az induláskor hiányzik. Az inicializálási kísérletek után a kártya bekerül, a rövid SEL újrapróbálja az olvasást. Ezután a teljes normál teszt lefut. |
| `last-row` | A második oldal első sorából a fel nyíllal visszalép az első oldal utolsó sorára. Ellenőrzi, hogy a 21. program indul el. |
| `paging` | 86 fájl, öt oldal. Minden oldalt ellenőriz négy előre- és négy visszalapozás során. A `--trace` megadja az egyes lapozások idejét és az SD-szektorolvasások számát. |
| `long-names` | Két, azonos 15 karakterrel kezdődő hosszú fájlnév határolja az első és a második oldalt. Mindkét fájlnak a megfelelő oldalon kell szerepelnie. |
| `prg-types` | Négy indítás a menüből, mindegyik után SEL-lel vissza a menübe. Egy `$0801`-es BASIC-program, amelynek sorhivatkozásai egy `$1001`-re mentett programéi: a betöltőnek újra kell láncolnia a sorokat, a RUN-nak a READY.-ig kell futnia, és a `$2D` és `$AE` címen a program végének kell állnia. Egy `$0700`-ról töltődő hibrid program, amely a `$0801`-es SYS 2061 sorával indul. Egy 61 KiB-os gépi kódú program `$1000` és `$FF7F` között, minden ROM alatt bájtpontosan, nullával kitöltött utolsó lappal. A teszt kiírja az NMI-kezelő leghosszabb futását és a következő NMI előtti legrövidebb szünetet C64-ciklusban. Végül egy 4 KiB-os Ultimax CRT `$F000`-n, amelynek el kell érnie az I/O-t. |
| `return-dir` | Két szint mélyen, hosszú nevű mappában (`/Media Files/Second Level`) indít egy PRG-t, egy Koala képet, egy WAV-ot és egy CVD-t. Minden indítás után a rövid SEL-nek ugyanabba a mappába kell visszahoznia a menüt. A Koala képnek bájtpontosan kell megjelennie, a WAV első 500 mintájának pontosnak kell lennie, a CVD-nek pedig a fájl végéig kell futnia. A hosszú SEL-lel BASIC-be lépés után a rövid SEL is ide tér vissza. Kártyacsere után a menü a gyökérben nyílik meg. |
| `crt-sel` | Egy generált, 8 KiB-os ROML CRT elindul a menüből. Hosszú SEL után a BASIC-nek kell jelentkeznie. |
| `crt-reset` | Ugyanez a C64 reset gombjával. A teszt számlálja a CRT indításait, majd ellenőrzi a BASIC READY. feliratát. |
| `menu-reset` | A C64 reset gombja a menüben. A gépnek BASIC-be kell indulnia, nem a ROML betöltőbe. Utána egy kézfogás nélküli parancsbájt a $DFxx területen nem válthat ki semmit. A rövid SEL újra betölti a menüt. |
| `menu-sel` | Ugyanez hosszú SEL-lel a menüből. |
| `card-swap` | Induláskor másik kártya van a foglalatban, mint a SEL megnyomásakor. A rövid SEL újrainicializálja az új kártyát, és a teljes normál teszt az új kártya fájljaival fut le. |
| `launch-errors` | A firmware kilenc indítást elutasít: rossz méretű KOA, 16 KiB-os CRT, CVD üres pluginnal, négy be nem tölthető PRG, valamint KOA és WAV hiányzó pluginnal. A négy PRG: üres fájl, csak betöltési cím, egy `$02A7`-es autostart, amelynek kitöltött lapja a `$0318`-as NMI-vektorra és az indítóra esne, és egy `$FFFF`-en túlnyúló program. Minden esetben vissza kell állnia a menüképnek és a színeknek, a kurzornak a kiválasztott soron kell maradnia, az állapotsorban pedig a hibaszövegnek kell megjelennie. Ilyen például a `PLUGIN MISSING: KOAPLUGIN.PRG` és a `PLUGIN DAMAGED: CVDPLUGIN.PRG`. Végül egy PRG-nek el kell indulnia ugyanabban a munkamenetben. |
| `no-card` | Nincs kártya sem induláskor, sem a SEL megnyomásakor. A beépített hibaképernyőn a `NO SD CARD FOUND` szövegnek kell megjelennie. Hosszú SEL után a gépnek BASIC-be kell lépnie. A kártya behelyezése után a rövid SEL elindítja a menüt. |
| `not-fat` | A kártya válaszol, de nincs rajta FAT kötet. Ennek a hibaképernyőnek a szövege `SD CARD IS NOT FAT32 OR FAT16`. Jó kártyára cserélés után a SEL elindítja a menüt. |
| `missing-menu` | A FAT16 kártyáról hiányzik az EASYSD.PRG. A hibaképernyőn az `EASYSD.PRG NOT FOUND` szövegnek kell megjelennie. |
| `bad-menu` | Az EASYSD.PRG más API-verzióhoz készült, majd egy csonka példány kerül a kártyára. A hibaképernyő mindkét esetben megjelenik. |
| `read-error` | Az EASYSD.PRG egyik szektora adathibát jelez. A hibás menü helyére a firmware az `SD CARD READ ERROR` képernyőt küldi. |
| `wav` | A kártyán egy `/PLUGINS` mappa van a WAV és a CVD pluginnal, mellette egy generált, 3000 mintás `SOUND.WAV`. A menüből indított WAVPLUGIN.PRG-nek meg kell kapnia a fájl útvonalát, a módválasztóban a SID 4 bites módot választja a teszt. A `$D418` írásainak a minták felső félbájtjait kell hozniuk sorrendben, 90 ciklusonként (10947 Hz), utána a `$80` kitöltést. Minden mintának pontosnak kell lennie: az előző minta megismétlése azt jelentené, hogy a firmware a C64 olvasása után állította be a lapot. A teszt kiírja, hogy a strobe után legkésőbb mennyi idővel kerül ki a lap. Lejátszás közben a rövid SEL-nek vissza kell töltenie a menüt. |
| `wav-digimax` | Ugyanez DigiMax módban: a teljes bájtoknak a CIA2 B portján (`$DD01`) kell megjelenniük. Itt a C64 már 10 ciklussal a strobe után olvas (SID módban 15-tel), ez a szorosabb eset. Végül a C64 reset gombjának BASIC-be kell vinnie a gépet. |
| `cvd` | Egy generált, 20 blokkos (8000 bájtos) `VIDEO.CVD` lejátszása. Minden 400 bájtos NI-blokknak bájtpontosan kell megérkeznie, a lejátszónak a fájl végén meg kell állnia, a kártyának el kell rejtőznie, a SEL-nek pedig vissza kell töltenie a menüt. |
| `all` | Mind a huszonegy eset külön bekapcsolással, az első hibáig. |

Minden esetben ellenőrzi a teszt, hogy a ROML NMI-kezelője még az AVR következő bájtja előtt leolvassa a sajátját a lapvonalakról. Ha egy badline ennél tovább tartja fel, a következő bájt kerül a helyére. A teszt ilyenkor akkor is hibával leáll, ha a két bájt véletlenül megegyezik. A futás végén kiírja, legkésőbb hány ciklussal az él után olvasott a kezelő.

Gyors ismétlés az utolsó harness fordítással, illetve saját HEX-fájllal és szándékos átviteli hibával külön-külön is lehetséges.

```powershell
node Tools/harness/run.js --scenario all
node Tools/harness/run.js --hex EasySD/build/_arduino-compile/EasySD.ino.hex --trace
node Tools/harness/run.js --drop-nmi 300
```

A harmadik parancs kihagyja a 300. NMI-impulzust a C64 bemenetén. A jelenlegi betöltőnél a várt eredmény `[FAIL] Loader stub timeout`. A számozás minden bekapcsoláskor 1-től indul. A külön megadott HEX-hez is az aktuális `EasySD/build/` könyvtár ROML-, PRG- és szimbólumfájljaival fut a teszt.

A CRT-tesztek a KERNAL 901227-03 változatát és egy szabványos, egyetlen CHIP blokkot tartalmazó tesztképet használnak. A RAM-ba másolt CRT indulásakor a betöltő a KERNAL ellenőrzése után nullázza a `$8004` címen a `CBM80` azonosító első bájtját. A két belépési vektor és az SD-n lévő fájl változatlan. Az azonosítót futás közben ellenőrző vagy visszaíró programok eltérően viselkedhetnek. A `launch-errors` csak azt ellenőrzi, hogy a 16 KiB-os kép elutasítása megtörténik. Az Ultimax-képek közül a `prg-types` egy 4 KiB-os ROMH-t futtat, a bankváltós cartridge-eket a teszt nem fedi le.

Siker esetén a kilépési kód 0. Hiba esetén a kód nem nulla, és futás közbeni hibánál látható a két CPU programcíme, az NMI-impulzusok, IO2-hozzáférések, resetek és szektorolvasások száma, valamint a kiválasztott EPROM-lap. A kiírt idő a bekapcsolás óta eltelt szimulált idő.

## Mit modellez?

- [board.js](board.js) az avr8js segítségével futtatja a 16 MHz-es AVR-t 2 KiB SRAM-mal. Mindhárom időzítőt, az A6-os analóg gombot, az SPI-t és az UART-ot emulálja. A Timer2 azért kell, mert a kezelő nélkül engedélyezett megszakítás a valódi chipen is a 0-s címre ugrik. A D4–D7 és A0–A3 kimenetek választják ki az EPROM lapját. A D2 az EXROM, a D8 az NMI, a D9 a RESET vezetéket kezeli. Az NMI és a RESET a C64 oldalán felhúzott, közös vezeték: a C64 reset gombja a D9 bemeneten is látszik. A C64 $DF00–$DFFF hozzáférései a D3 bemeneten megszakítást váltanak ki.
- [c64.js](c64.js) a Sfotty 6502 magot használja a 6510 utasításainak végrehajtására. Modellezi a bankváltást, a ROM-okat, a PAL raszterszámlálót és raszter-IRQ-t, mindkét CIA A és B időzítőjét a megszakításvezérléssel (CIA1 → IRQ, CIA2 → NMI a cartridge NMI-jével együtt), valamint a VIC badline-jait. Badline-on a BA a 12. ciklustól alacsonyan tartja a CPU RDY bemenetét, a 15–54. ciklusban a VIC birtokolja a buszt. A PLA olvasáskor csak magas BA mellett választja ki az I/O-t, ezért a várakozó `$DFxx` olvasás nem ad újabb `/IO2` impulzust. A SID és a CIA2 B port írásait ciklusszámmal rögzíti. A két CPU közös szimulált időben fut.
- [sd.js](sd.js) egy olvasásra szolgáló, memóriabeli FAT16 lemezt készít, alkönyvtárakkal. Csere után a kártya inicializálatlan, és újrainicializálásig minden olvasást elutasít. Kijelölt szektorok olvasásakor a kártya adathiba-tokent ad vissza. A firmware saját SdFat kódja SPI-n keresztül olvassa a szektorokat. A fájlok fordított sorrendben kerülnek a kártyára.
- [run.js](run.js) tartalmazza az ellenőrzéseket. A menü tartalmát közvetlenül a betöltés után összeveti a C64 RAM-jával. A hibaképernyőnél ugyanezt teszi a firmware által beírt három bájt kivételével, majd a képernyőmemóriából kiolvassa a szöveget. A tesztprogram minden lehetséges bájtértéket tartalmaz, és a saját fájlszámát írja a $C100 címre. A teszt ellenőrzi a kód futását és a betöltött bájtokat is.

A modell a fenti adatátviteli útvonalak tesztelésére készült. A VIC-II képét és a sprite-DMA-t, a SID hangját, a CIA TOD-órát és soros portját, a billentyűzetmátrixot, a kártyaírást és az SD-kártyák változó késleltetését nem szimulálja. A CIA indítási és IRQ-késleltetései sincsenek benne: egy periódus pontosan latch + 1 ciklus. Az avr8js 2 ciklus alatt fogad el egy megszakítást a valódi 4 helyett, ezért a WAV-lejátszásnál a lap a hardveren néhány ciklussal később kerül ki, mint amit a teszt kiír. A CVD-lejátszónál a teszt az átvitelt ellenőrzi, a kép kirajzolását nem. Az elektromos hibák, érintkezési problémák és a valódi időzítési tartalék méréséhez továbbra is fizikai hardver kell.
