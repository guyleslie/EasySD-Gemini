# EasySD tesztkörnyezet PC-re

A teszt a lefordított ATmega328P firmware-t és a PAL C64 gépi kódját futtatja együtt. A program kezeli a SEL gombot, és a legtöbb tesztben a KERNAL billentyűzetpufferén keresztül adja meg a bemenetet. A `keyboard` teszt közvetlenül a CIA1 billentyűzetmátrixát használja. Az eredmény a terminálon jelenik meg. A teszt nem fér hozzá fizikai SD-kártyához, COM-porthoz vagy ISP-programozóhoz.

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

A `harness` cél először lefuttatja a [modell saját tesztjeit](model.test.js), majd újrafordítja a menüt, a ROML betöltőt, a beépített hibaképernyőt, a pluginokat és a Nano firmware-t. A teszt HEX-fájlja az `EasySD/build/harness/` mappába kerül, az ISP feltöltési csomag változatlan marad. A `--debug` a firmware soros naplózását kapcsolja be. A `--trace` megjeleníti a szimulált időt, a SEL és RESET eseményeket, a fontosabb C64 programcímeket, a küldött parancsbájtokat és az elérhető UART-naplót. Debug firmware-nél a D0 TRACE impulzuscsoportjait is (`TRACE n`). Ilyenkor a teszt ellenőrzi, hogy az első menü 1, 2, 3, 4, 5, a pluginból SEL-lel visszatöltött menü 2, 3, 4, 5, a lejátszás közbeni C64-reset pedig 9 jelzést adott. A naplósorokat is ellenőrzi: az elutasított indítások hibakódját (`launch-errors`), az SD-hibát (`prg-read-error`), a WAV és a CVD végének okát, és azt, hogy a CVD-nél naplózott késések száma egyezik-e a lejátszó által olvasott BUSY jelekkel.

| `--scenario` | Ellenőrzés |
|---|---|
| `normal` | Indulás BASIC-be, 5 ms-os gombimpulzus kiszűrése, rövid SEL, menüátvitel, IO2 kommunikáció, 23 fájl rendezése, memóriakijelzés, lapozás oda-vissza, PRG futtatása és hosszú SEL után újra BASIC. Ez az alapértelmezés. |
| `cold-boot` | Három bekapcsolás. A C64 indul előbb felhúzott EXROM-mal, majd a Nano indul előbb kezdetben alacsony EXROM-mal és nem nullázott RAM-mal. Mindkét esetben a BASIC kurzorának egy teljes villanását is látni kell. Végül szándékosan alacsony EXROM mellett a KERNAL-nak még az AVR indulása előtt be kell lépnie a ROML betöltőbe. |
| `late-card` | A kártya az induláskor hiányzik. Az inicializálási kísérletek után a kártya bekerül, a rövid SEL újrapróbálja az olvasást. Ezután a teljes normál teszt lefut. |
| `last-row` | A második oldal első sorából a fel nyíllal visszalép az első oldal utolsó sorára. Ellenőrzi, hogy a 21. program indul el. |
| `paging` | 86 fájl, öt oldal. Minden oldalt ellenőriz négy előre- és négy visszalapozás során. A `--trace` megadja az egyes lapozások idejét és az SD-szektorolvasások számát. |
| `long-names` | Két, azonos 15 karakterrel kezdődő hosszú fájlnév határolja az első és a második oldalt. Mindkét fájlnak a megfelelő oldalon kell szerepelnie. |
| `prg-types` | Négy indítás a menüből, mindegyik után SEL-lel vissza a menübe. Egy `$0801`-es BASIC-program, amelynek sorhivatkozásai egy `$1001`-re mentett programéi: a betöltőnek újra kell láncolnia a sorokat, a RUN-nak a READY.-ig kell futnia, és a `$2D` és `$AE` címen a program végének kell állnia. Egy `$0700`-ról töltődő hibrid program, amely a `$0801`-es SYS 2061 sorával indul. Egy 61 KiB-os gépi kódú program `$1000` és `$FF7F` között, minden ROM alatt bájtpontosan, nullával kitöltött utolsó lappal. A teszt kiírja az NMI-kezelő leghosszabb futását és a következő NMI előtti legrövidebb szünetet C64-ciklusban. Végül egy 4 KiB-os Ultimax CRT `$F000`-n, amelynek el kell érnie az I/O-t, és a ROM-jának a `$3000-$3FFF` RAM-ban is meg kell lennie, mert a VIC Ultimax módban ott látja a ROMH felső 4 KiB-ját. |
| `return-dir` | Két szint mélyen, hosszú nevű mappában (`/Media Files/Second Level`) indít egy PRG-t, egy PRG-ként mentett Koala képet, egy WAV-ot és egy CVD-t. Minden indítás után a rövid SEL-nek ugyanabba a mappába kell visszahoznia a menüt. A pluginok saját kilépése is ide vezet: a képről RUN/STOP, a WAV lejátszásából SPACE, a WAV módválasztójából RUN/STOP, a CVD lejátszásából RETURN, és a CVD vége is. A Koala képnek bájtpontosan kell megjelennie, a WAV első 500 mintájának a 6581-es SID-hez felismert táblázatból pontosnak kell lennie, egy második WAV-nál a kézzel választott 8580-as sor első 100 mintájának pedig a 8580-as táblázatból. Egy 6581-re állított ARM2SID-nél a lejátszónak fel kell ismernie a chipet, az ARM2SID sorra kell állnia, a lejátszás idejére 8580-ra kell állítania, és az első 100 mintának a mért ARM2SID-táblázatból kell jönnie; innen RETURN-nel lép ki, és a chip eredeti beállításainak vissza kell térniük, a CVD-nek pedig a fájl végéig kell futnia. A hosszú SEL-lel BASIC-be lépés után a rövid SEL is ide tér vissza. A címkép csak a bekapcsolás utáni első menüben jelenhet meg, a visszatéréseknél nem. A kurzornak minden visszatérés után az elindított fájl során kell állnia. A Koala-néző a képernyőmemóriába színeket ír, ezek karakterként nem látszhatnak. Kártyacsere után a menü a gyökérben nyílik meg, az első soron. |
| `return-page` | 86 fájl, öt oldal. A negyedik oldal nyolcadik programja után a SEL-nek ugyanarra az oldalra és sorra kell visszahoznia a menüt, hosszú SEL és BASIC után is. Onnan a visszalapozásnak, valamint az oldalhatáron a fel és a le nyílnak is működnie kell. Indítás nélkül, a menüben nyomott rövid vagy hosszú SEL után is az utolsó oldalnak és sornak kell visszajönnie: ezt a sort a menü a C64 memóriájában őrzi. Ha egy program felülírta, a firmware által megjegyzett, indított sor számít. Kártyacsere után az első oldal első sora következik. |
| `crt-sel` | Egy generált, 8 KiB-os ROML CRT elindul a menüből. Hosszú SEL után a BASIC-nek kell jelentkeznie. |
| `crt-reset` | Ugyanez a C64 reset gombjával. A teszt számlálja a CRT indításait, majd ellenőrzi a BASIC READY. feliratát. |
| `menu-reset` | A C64 reset gombja a menüben. A gépnek BASIC-be kell indulnia, nem a ROML betöltőbe. Utána egy kézfogás nélküli parancsbájt a $DFxx területen nem válthat ki semmit. A rövid SEL újra betölti a menüt. |
| `menu-sel` | Ugyanez hosszú SEL-lel a menüből. |
| `card-swap` | Induláskor másik kártya van a foglalatban, mint a SEL megnyomásakor. A rövid SEL újrainicializálja az új kártyát, és a teljes normál teszt az új kártya fájljaival fut le. |
| `launch-errors` | Tizennyolc indítás nem sikerülhet, köztük 16 bites, sztereó, 44,1 kHz-es és csonka WAV, RSID és csonka SID, valamint hibás CVD. A `.KOA` fájlt már a menü elutasítja `FILE TYPE NOT SUPPORTED` szöveggel, mert ez már nem fájltípus. A többit a firmware utasítja el: hiányzó resetvektorú Ultimax CRT, 16 KiB-os CRT, Epyx FastLoad típusú (10-es) CRT, CVD üres pluginnal, négy be nem tölthető PRG, valamint hiányzó pluginú Koala-PRG és WAV. A négy PRG: üres fájl, csak betöltési cím, egy `$02A7`-es autostart, amelynek kitöltött lapja a `$0318`-as NMI-vektorra és az indítóra esne, és egy `$FFFF`-en túlnyúló program. Minden esetben vissza kell állnia a menüképnek és a színeknek, a kurzornak a kiválasztott soron kell maradnia, az állapotsorban pedig a hibaszövegnek kell megjelennie. Ilyen például a `PLUGIN MISSING: KOAPLUGIN.PRG` és a `PLUGIN DAMAGED: CVDPLUGIN.PRG`. Végül egy PRG-nek el kell indulnia ugyanabban a munkamenetben. |
| `no-card` | Nincs kártya sem induláskor, sem a SEL megnyomásakor. A SEL után az SdFat egyszer, 2 másodpercig keresi a kártyát. A beépített hibaképernyőn a `NO SD CARD FOUND` szövegnek kell megjelennie. Hosszú SEL után a gépnek BASIC-be kell lépnie. A kártya behelyezése után a rövid SEL elindítja a menüt. |
| `not-fat` | A kártya válaszol, de nincs rajta FAT kötet. Ennek a hibaképernyőnek a szövege `SD CARD IS NOT FAT32 OR FAT16`. Jó kártyára cserélés után a SEL elindítja a menüt. |
| `missing-menu` | A FAT16 kártyáról hiányzik az EASYSD.PRG. A hibaképernyőn az `EASYSD.PRG NOT FOUND` szövegnek kell megjelennie. |
| `bad-menu` | Az EASYSD.PRG más API-verzióhoz készült, majd egy csonka példány kerül a kártyára. A hibaképernyő mindkét esetben megjelenik. |
| `read-error` | Az EASYSD.PRG egyik szektora adathibát jelez. A hibás menü helyére a firmware az `SD CARD READ ERROR` képernyőt küldi. |
| `wav` | A menüből induló WAVPLUGIN.PRG a `/SOUND.WAV` 68 536 mintáját játssza le SID 8-BIT módban. A minták előtt és után más RIFF-blokkok is vannak, ezek nem szólalhatnak meg. A teszt ellenőrzi a 8580 felismerését, a módválasztó öt sorát, a kijelölő sávot és a színeket, Mahoney SID-beállításait, minden ROML-bájtot és a 8580-as táblázatból a `$D418`-ra írt értékeket. A számláló felső bájtjának csökkentésekor és a billentyűk lekérdezésekor is pontosan 90 ciklus telhet el két SID-írás között. Az utolsó minta után a lejátszó magától kéri a menüt. Amikor újra kapcsolatot nyit, a cartridge-nek már rejtve kell lennie. |
| `wav-digimax` | A módválasztóban felfelé lépve a DIGIMAX módot választja. Az első 500 minta a CIA2 B portján (`$DD01`) megjelenő nyolcbites DigiMax-kimenettel és változó SD-késleltetéssel. A lejátszás közbeni C64-reset után a BASIC-nek kell elindulnia. |
| `cvd` | A `VIDEO.CVD` egy CVD2 fájl: fejléc és hét 3200 bájtos kép, 15 kép/s. A teszt minden ROML-olvasást ellenőriz: a 200 bájtos láncok előtti READY vagy BUSY jelet, a fájl bájtjait és a fájl vége utáni nullákat. Minden `$DD00` bankváltáskor a megjelenő bitképnek bájtra egyeznie kell a következő képpel. A bankok sorrendje 0, 1, 2, a képek 3 vagy 4 PAL-képkockánként váltanak, és legfeljebb egy képkockát csúszhatnak a menetrendhez képest. A képernyőn lévő bitképbe nem szabad írni. Az SD-olvasások előtt 0, 31, 63 vagy 127 várakozóbájt érkezik. A végén ellenőrzi a leállást, az EXROM elrejtését és a SEL gombot. |
| `cvd-slow` | Ugyanez lassú kártyával, 0, 31, 511 vagy 1023 várakozóbájttal. A lejátszónak BUSY jeleket kell kapnia, a képeknek pedig ilyenkor is bájtra pontosan és sorrendben kell megjelenniük, csak később. |
| `sid` | A `TUNE.SID` egy kétszámos PSID, `$1000–$B4FF` közötti adattal, lassú kártyával. Minden bájtnak a helyére kell kerülnie, a lejátszó saját programja és az EPROM ablaka alatt is. A teszt ellenőrzi a másodpercenkénti 50 lejátszóhívást, a számváltást, az órát és a képernyőt, majd a kilépést SPACE-szel és SEL-lel. A `DUAL.SID` a második SID-et a `$D420` címen várja: a lejátszónak át kell állítania az ARM2SID modelljét, és újra kell indítania az adatfolyamot. |
| `timing` | A `cold-boot`, `wav`, `wav-digimax`, `cvd` és `cvd-slow` együttes futtatása. |
| `keyboard` | A teszt lezárja a CIA1 mátrixának egy-egy érintkezőjét. A KERNAL olvassa be a le nyilat és a RETURN-t. A második programnak kell elindulnia. Előtte 25 RESTORE nem változtathatja meg a menü egyetlen bájtját sem; ugyanezt a `wav` a módválasztóban ellenőrzi. |
| `empty` | Üres gyökérkönyvtárban a kurzor a helyén marad, és a RETURN sem küld parancsot. |
| `partial-command` | Félbeszakított IO2 indítás után nincs reset, NMI vagy véletlen programindítás. A rövid SEL újranyitja a menüt. |
| `path-limits` | Azonos 31 bájtos előnézetű mappák és WAV-ok, visszalépés a szülőbe, 64 bájtos útvonal elutasítása és 63 bájtos útvonal megnyitása. A WAV a SID 4-BIT módban szól, az első száz hangminta azonosítja a fájlt. |
| `prg-banks` | Gépi kódú PRG-k indulnak a `$8000`, `$A000`, `$D000` és `$E000` címekről, mindegyik után SEL-lel vissza a menübe. Utána egy REX típusú (12-es) 8 KiB-os CRT, egy 4 KiB-os ROML CRT és egy PRG-ként mentett, `$8000`-es ROML-kép indul. Mindháromnak a `CBM80` vektorán át kell elindulnia, és a `$8004`-es aláírást törölnie kell a RAM-ból. |
| `fat32` | A menü és a PRG-k töredezett klaszterláncokon vannak. Az SD-adatblokk előtt 0, 31, 127 vagy 511 várakozó SPI-bájt érkezik. A `wav-digimax` ugyanezt a késleltetést használja FAT16-on. |
| `read-timeout` | Az SD elfogadja a szektorolvasást, de az adatblokk nem érkezik meg. Az SdFat időtúllépése után hibaképernyő, majd sikeres újrapróbálás következik. |
| `prg-read-error` | A PRG második szektorának hibája megszakítja az átvitelt. A program belépési pontja nem futhat le. |
| `all` | Mind a 33 eset külön bekapcsolással, az első hibáig. |

Minden esetben, amíg a menü fut, a teszt figyeli, mit mutat a VIC. Minden képkockának egy kész képernyővel kell egyeznie: azzal, amelyen a menü legutóbb billentyűre várt, vagy a következővel. A félig megrajzolt lista, a hiányos kurzor és a karaktersorok nélküli kép (DEN a $31-$33 sorban bekapcsolva) hiba.

## Hidegindítás és lejátszási időzítés

```powershell
python Tools/build.py harness --scenario timing --trace
node --test Tools/harness/wav.test.js
node --test Tools/harness/sid.test.js
node Tools/harness/run.js --scenario cold-boot --avr-start-ms 66.024 --reset-ms 80 --exrom-low --dirty-ram --trace
node Tools/harness/run.js --scenario wav-digimax --early-irq --sd-wait-bytes 127
node Tools/harness/run.js --scenario cvd --io2-ns 450 --setup-ns 300 --trace
```

A Node-parancsok az utolsó fordítás fájljait használják. A modellben mindkét CPU ugyanattól a bekapcsolástól számolja az időt. A PAL órajel reset alatt is jár. Az AVR időzítői csak az első utasítással indulnak, az MCUSR kezdeti értéke 1. A D9 a C64 resetjét is érzékeli. Az indulási idők a [projektben leírt feltételezésekből](../../docs/NEXT_STEPS.md#5-open-hypothesis-exrom-floats-during-the-avr-startup-window) származnak. A valódi lap felhúzását és a táp felfutását külön kell megmérni.

| Node-kapcsoló | Mit változtat |
|---|---|
| `--avr-start-ms`, `--reset-ms` | A Nano első utasításának és a C64 saját resetje végének ideje 0–2000 ms között. Alapból 66,024 ms (65 ms + 16384 órajel 16 MHz-en) és 50 ms. |
| `--exrom-low` | A vezérlés nélküli D2 alacsony szintet ad a PLA-nak a felhúzásig vagy a kimenet engedélyezéséig. Alapból magas. Ha ezt vagy az indulási időket megadod, a `cold-boot` csak a megadott esettel fut és BASIC-et vár. |
| `--dirty-ram` | Rögzített álvéletlen mintával tölti ki a C64 RAM-ját és a Nano SRAM-ját az indulás előtt. A CPU-k regiszterei változatlanok. |
| `--early-irq` | Az időzítő megszakítása már az alulcsorduláskor megjelenik. Alapból egy órajelciklussal később, a régebbi CIA szerint. |
| `--io2-ns` | Az összes `/IO2` impulzus szélessége nanoszekundumban, alapból fél PAL-ciklus, kb. 507,5 ns. |
| `--sd-wait-bytes` | Lejátszás közben minden SD-adattoken elé ennyi SPI-várakozóbájt kerül (0–65535). A `wav` alapból 511 várakozóbájttal teszteli a két 200 bájtos pufferfelet. A `cvd`-nél 0, 31, 63, 127, a `cvd-slow`-nál 0, 31, 511, 1023 ismétlődik. A `--trace` megadja az olvasás helyét a bájtsorozatban. |
| `--setup-ns` | Az utolsó AVR-portírástól a ROML olvasási ciklus kezdetéig előírt tartalék. Alapból 250 ns, azaz négy AVR-órajel. Ez választott teszthatár, az EPROM és a konkrét áramkör mért késleltetésével módosítható. |

A [mérés](timing.js) minden `$DF00` kéréshez megköveteli a D és a C port írását, majd a teljes nyolcbites `$80AB` olvasást. Azonos egymást követő mintáknál is észreveszi a késést. A `min margin` az előírt tartalékon felül maradó legkisebb idő, a bájtindex nullától indul. A mérés konzervatívan a ROML-ciklus kezdetéig számol. A két CPU az AVR-utasítások határán találkozik, így a modell nem írja le az összes cikluson belüli átmenetet.

- A WAV-nál a CIA1 Timer A két alulcsordulása között pontosan 90 PAL-ciklust várunk. Két kimeneti írás között SID módban 90, DigiMax módban 87–93 ciklus telhet el. Minden mintának a következő alulcsordulás előtt ki kell jutnia. A SID 15, a DigiMax 10 ciklussal a kérés után olvas. A `wav.test.js` a lefordított lejátszó megszakítását önmagában futtatja: a négy SID-mód táblázatát, a mintaszámlálót, a némítást, a 90 ciklusos kimenetet, a kilépőbillentyűket és a hatástalan RESTORE-t.
- A `sid.test.js` a SID-lejátszót önmagában futtatja, a firmware helyett egy egyszerű bájtforrással ([sid.js](sid.js)): betöltés sokféle címre, a lejátszó helye, 1–256 szám, hívási ütem PAL és NTSC zenénél, `$01` beállítása, óra, billentyűk, képernyő, valamint a második SID keresése, az ARM2SID beállítása és a chip típusának átállítása.
- A CVD-nél a lejátszó a `$DF00` kérés után legalább 14 ciklussal olvas, és két kérés között legalább 18 ciklus telik el. Minden 200 bájtos lánc előtt READY (`$5A`) vagy BUSY (`$00`) jelnek kell érkeznie. BUSY után a lejátszó újra kér. Az utolsó kérés a következő lánc jelét kéri, ezt a lejátszó már nem olvassa be.
- A harnesz minden `$DD00` bankváltásnál ellenőrzi a 20 képsor bitképét, a képernyő- és színbájtokat, a VIC-regisztereket, a 0, 1, 2 bankos sorrendet és a 15 kép/s-os ütemet. A váltásnak a kép alatt, a 234. sor után kell történnie. A `--trace` kiírja a rasztersort.

Az alábbi hibapróbák a jelenlegi kiadásban szándékosan nem nulla kilépési kódot adnak. Sorrendben a korai ROML-indítást, a késő SD-adatot és az elégtelen beállási időt tesztelik. Az `/IO2` impulzus szélessége már nem hibaforrás: a firmware minden `/IO2`-t az INT1 lefutó élén fogad.

```powershell
node Tools/harness/run.js --scenario cold-boot --exrom-low
node Tools/harness/run.js --scenario wav --sd-wait-bytes 7000
node Tools/harness/run.js --scenario wav-digimax --setup-ns 4500
```

## Eredmények és hibakeresés

A médialejátszási tesztek a Windows kiadási csomaghoz hasonlóan rejtett PLUGINS mappát és rejtett pluginokat használnak. A menünek ki kell hagynia őket a listából, az indítónak viszont meg kell találnia őket.

A fordító által közölt statikus SRAM-méretből és a legkisebb megfigyelt AVR veremmutatóból a teszt megbecsüli a megmaradt helyet. A két részletben írt veremmutató köztes értékét kihagyja. A becslés a lefutott kódutakra vonatkozik, és nem mér dinamikus memóriafoglalást.

Minden esetben ellenőrzi a teszt az NMI-élek és a kezelő olvasásainak egyezését, valamint azt, hogy a ROML NMI-kezelője még az AVR következő bájtja előtt leolvassa a sajátját a lapvonalakról. Ha egy badline ennél tovább tartja fel, a következő bájt kerül a helyére. A teszt ilyenkor akkor is hibával leáll, ha a két bájt véletlenül megegyezik. A futás végén kiírja, legkésőbb hány ciklussal az él után olvasott a kezelő.

Gyors ismétlés az utolsó harness fordítással, illetve saját HEX-fájllal és szándékos átviteli hibával külön-külön is lehetséges.

```powershell
node Tools/harness/run.js --scenario all
node Tools/harness/run.js --hex EasySD/build/_arduino-compile/EasySD.ino.hex --trace
node Tools/harness/run.js --drop-nmi 300
```

A harmadik parancs kihagyja a 300. NMI-impulzust a C64 bemenetén. A jelenlegi betöltőnél a várt eredmény `[FAIL] NMI count mismatch: 301 edges, 300 handler reads`. A számozás minden bekapcsoláskor 1-től indul. A külön megadott HEX-hez is az aktuális `EasySD/build/` könyvtár ROML-, PRG- és szimbólumfájljaival fut a teszt.

A CRT-tesztek a KERNAL 901227-03 változatát és egy szabványos, egyetlen CHIP blokkot tartalmazó tesztképet használnak. A RAM-ba másolt CRT indulásakor a betöltő a KERNAL ellenőrzése után nullázza a `$8004` címen a `CBM80` azonosító első bájtját. A két belépési vektor és az SD-n lévő fájl változatlan. Az azonosítót futás közben ellenőrző vagy visszaíró programok eltérően viselkedhetnek. A `launch-errors` a 16 KiB-os kép és a resetvektort el nem érő ROMH elutasítását is ellenőrzi. Az Ultimax-képek közül a `prg-types` egy 4 KiB-os ROMH-t futtat, a bankváltós cartridge-eket a teszt nem fedi le.

Siker esetén a kilépési kód 0. Hiba esetén a kód nem nulla, és futás közbeni hibánál látható a két CPU programcíme, az NMI-impulzusok, IO2-hozzáférések, resetek és szektorolvasások száma, valamint a kiválasztott EPROM-lap. A kiírt idő a bekapcsolás óta eltelt szimulált idő.

## Mit modellez?

- [board.js](board.js) az avr8js segítségével futtatja a 16 MHz-es AVR-t 2 KiB SRAM-mal. Az avr8js 0.21.1 időzítését a [négyciklusos megszakításbelépéshez](https://onlinedocs.microchip.com/oxy/GUID-EC8D3BAB-0B5E-454F-AB6E-6A7C91C6F103-en-US-3/GUID-8C0F4A60-74A0-45B1-9A2B-DF6EB2BCCB82.html) igazítja. A megszakítások engedélyezése után [még egy utasítás lefut](https://onlinedocs.microchip.com/oxy/GUID-317042D4-BCCE-4065-BB05-AC4312DBC2C4-en-US-2/GUID-D7A8D3E7-DF5F-4CD6-8764-B5039BC9E5FE.html), így a veremmutató alsó bájtja is a helyére kerül. Mindhárom időzítőt, az A6-os analóg gombot, az SPI-t és az UART-ot emulálja. A Timer2 azért kell, mert a kezelő nélkül engedélyezett megszakítás a valódi chipen is a 0-s címre ugrik. A D4–D7 és A0–A3 kimenetek választják ki az EPROM lapját. A D2 az EXROM, a D8 az NMI, a D9 a RESET vezetéket kezeli. Az NMI és a RESET a C64 oldalán felhúzott, közös vezeték: a C64 reset gombja a D9 bemeneten is látszik. A C64 `$DF00–$DFFF` hozzáféréseinek impulzusa a [bemeneti szinkronizálás](https://onlinedocs.microchip.com/oxy/GUID-173AD72D-41FE-4760-A93C-7078A02BD908-en-US-7.1.1/GUID-040ADDFA-E9F2-47A4-8D4F-8E18A8B1F86D.html) után látszik D3-on. A WAV az INT1 megszakítást használja, a CVD közvetlenül olvassa a PIND regisztert.
- [c64.js](c64.js) a Sfotty 6502 magot használja a 6510 utasításainak végrehajtására. Modellezi a bankváltást, a ROM-okat, a PAL raszterszámlálót és raszter-IRQ-t, mindkét CIA A és B időzítőjét a megszakításvezérléssel (CIA1 → IRQ, CIA2 → NMI a cartridge NMI-jével és a RESTORE billentyűvel együtt), valamint a VIC badline-jait. Badline-on a BA a 12. ciklustól alacsonyan tartja a CPU RDY bemenetét, a 15–54. ciklusban a VIC birtokolja a buszt. A PLA olvasáskor csak magas BA mellett választja ki az I/O-t, ezért a várakozó `$DFxx` olvasás nem ad újabb `/IO2` impulzust. A SID és a CIA2 B port írásait ciklusszámmal rögzíti. Az ARMSID konfigurációs felületének válaszát (`$D41B`/`$D41C`) is utánozza, ha a teszt bekapcsolja. A két CPU közös szimulált időben fut.
- [sd.js](sd.js) egy olvasásra szolgáló, memóriabeli FAT16 vagy FAT32 lemezt készít, alkönyvtárakkal. Csere után a kártya inicializálatlan, és újrainicializálásig minden olvasást elutasít. Kijelölt szektorok olvasásakor a kártya adathiba-tokent ad vissza. A firmware saját SdFat kódja SPI-n keresztül olvassa a szektorokat. A fájlok fordított sorrendben kerülnek a kártyára.
- [run.js](run.js) tartalmazza az ellenőrzéseket. A menü tartalmát közvetlenül a betöltés után összeveti a C64 RAM-jával. A hibaképernyőnél ugyanezt teszi a firmware által beírt három bájt kivételével, majd a képernyőmemóriából kiolvassa a szöveget. A tesztprogram minden lehetséges bájtértéket tartalmaz, és a saját fájlszámát írja a $C100 címre. A teszt ellenőrzi a kód futását és a betöltött bájtokat is.

A modell a fenti adatátviteli útvonalak tesztelésére készült. A VIC-II képét és a sprite-DMA-t, a SID hangját, a CIA TOD-órát és soros portját, a többgombos billentyűkombinációkat, a kártyaírást és a valódi SD-kártyák teljes késleltetési tartományát nem szimulálja. A CIA időzítők indulása, kényszerített újratöltése és megszakításjelzése [Wolfgang Lorenz modelljét](https://ist.uwaterloo.ca/~schepers/MJK/cia6526.html) követi. A [korábbi IRQ-jelzés](https://codebase.c64.org/doku.php?id=base%3Adetecting_6526_vs_6526a_cia_chips) külön kapcsolható. A CIA-változatok egyéb eltéréseit a teszt nem fedi le. A CVD-lejátszónál a teszt az átvitelt és a képernyő memóriáját ellenőrzi, a videójelet nem állítja elő. Az elektromos hibák, érintkezési problémák és a valódi időzítési tartalék méréséhez továbbra is fizikai hardver kell.
