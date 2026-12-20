# Rink & Pitch

Oma urheilusovellus puhelimeen: jääkiekko (NHL, Liiga, suomalaiset NHL:ssä) ja jalkapallo (Valioliiga, Championship, La Liga, Serie A, Bundesliiga, Ligue 1, Mestarien liiga, Eurooppa-liiga, Konferenssiliiga, MLS). Suosikit: Chicago Blackhawks, Manchester United ja LA Galaxy.

Mukana on myös **Rink & Pitch Lab** (`lab.html`): jalkapallon syvädata ja taktiikka viidestä suuresta sarjasta, Manchester United etusijalla.

## Miten se toimii

1. GitHub Actions herää 10 minuutin välein. Ensin `scripts/should-run.mjs` päättää, päivitetäänkö: aina kun jokin peli on käynnissä tai alkamassa, muuten noin kahden tunnin välein, ja yöllä 01–06 Suomen aikaa ei lainkaan (Run workflow toimii aina). Päivitys ajaa skriptin `scripts/build-data.mjs`, joka hakee tulokset, sarjataulukot, tilastot ja uutiset (ESPN, NHL:n oma rajapinta, Liiga, The Athletic, BBC, Sky Sports, The Guardian, Yle, Iltalehti, Ilta-Sanomat ym.) ja laskee kuumimmat ja kylmimmät joukkueet sekä syvädatan nostot.
2. Samassa ajossa `scripts/build-lab.mjs` päivittää Labin syvädatan, mutta vain jos edellinen haku on yli 6 tuntia vanha. Syvädata muuttuu vain otteluiden jälkeen, joten tiheämpi haku ei toisi mitään uutta.
3. Samassa ajossa `scripts/extras.mjs` tekee joukkueiden kokoonpanot (rosterit), pelaajasivut, pistepörssit, haun, NHL:n siirrot (ESPN), draft-rankingin ja suosikin prospektit. `scripts/projections.mjs` simuloi loppukauden 10 000 kertaa oikealla otteluohjelmalla (NHL, Liiga ja sarjamuotoiset jalkapallosarjat): pudotuspeli- ja sijoitustodennäköisyydet, NHL:n draft-lotto ja joukkueiden voimaluvut, joista sovellus laskee otteluiden voittotodennäköisyydet. Jalkapallossa viiden suuren sarjan voimaluvut ovat 70 % xG:tä (Understat, Labin datasta) ja 30 % toteutuneita maaleja, kotietu mitataan kauden otteluista ja jokaisessa simuloidussa kaudessa joukkueiden taso arvotaan epävarmuuden mukaan. Championshipissä ja MLS:ssä ei ole xG-dataa, joten niissä käytetään maaleja. Pudotuspelikaaviot näkyvät vain keväällä, kun pudotuspelit ovat käynnissä. NHL-otteluihin tehdään laukauskartta ja xG-käyrä play-by-play-datasta (`scripts/game-details.mjs`, xG-malli Labista).
4. Kaikki julkaistaan GitHub Pagesiin. Puhelimessa sovellus lataa uusimman datan aina kun avaat sen.
5. Koneella (yli 1024 pikselin levyinen ikkuna) sekä Rink & Pitch että Lab avautuvat työpöytäversiona: välilehdet ovat vasemmassa sivupalkissa ja sisältö kahdessa tai kolmessa palstassa. Yli 2000 pikselin näytöillä (esim. 2K) sisältö levenee koko ruudulle neljään palstaan ja teksti ja kaaviot suurenevat hieman. Puhelimessa näkymä pysyy mobiiliversiona.

## Rink & Pitch Lab

Avaa Lab sovelluksen yläkulman **Lab**-napista tai suoraan osoitteesta `https://KÄYTTÄJÄNIMESI.github.io/rink-and-pitch/lab.html`. Labin voi lisätä kotinäytölle omaksi kuvakkeekseen samalla tavalla kuin pääsovelluksen.

- **United:** pisteet verrattuna odotettuihin pisteisiin, xG-trendi, taktinen sormenjälki, seuraavan vastustajan ennakko, pelitilanteet, muodostelmat ja manageriaikakaudet kaudesta 2014/15.
- **Teams:** tyylikartta, joukkueiden sormenjäljet, lähimmät tyylivastineet viidestä sarjasta ja odotettujen pisteiden taulukko.
- **Matches:** Unitedin otteluraportit: xG-kulku, laukauskartat ja pelitapamittarit.
- **Players:** kahden pelaajan vertailu prosenttipisteinä, viimeistely ja pelaajaprofiilit. Pelaaja B valitaan oletuksena tilastollisesti lähimmäksi vastineeksi.
- **Learn:** analyytikkokurssi kumpaankin lajiin (22 oppituntia neljällä tasolla, tarkistettu valmennusliittojen ja analytiikkalähteiden aineistoja vasten). Jokaisessa oppitunnissa "Spot it live" -lista, "Say it like an analyst" -esimerkit, visa ja aiheen videot. Peruskurssin jälkeen avautuvat syventävät opinnot: kaksitoista aihetta per laji kolmen ammattilaisen silmin (valmentaja → scout → data-analyytikko), lähteet linkkeineen. Työkalut: xG-laskuri, maalipaikkasimulaattori, animoidut taktiikkataulut, ottelumuistio (ottelukello sekunnin tarkkuudella, synkronointi TV-kuvaan, aikajana, momentumkaavio, muokattava tapahtumaloki, näppäinoikotiet koneella ja automaattinen raportti pelitavasta ajan yli), videopankki (YouTube) ja sanastokortit. Edistyminen tallentuu selaimeen.

Datalähteet:

- **Understat:** xG, PPDA, syvät syötöt, laukaukset ja pelaajatilastot viidestä sarjasta.
- **Varalähde (ESPN + FPL):** Understat on ollut alhaalla 2.11.2026 alkaen. Silloin Lab rakentuu ESPN:n ottelutilastoista (pallonhallinta, laukaukset, syötöt, taklaukset, muodostelmat, pelaajat) ja FPL:n Opta-xG:stä Valioliigaan (`scripts/lab-open.mjs`). Otteluiden välimuisti julkaistaan tiedostona `lab/cache.json`, joten jokainen ajo hakee vain uudet ottelut. Kun Understat palaa, Lab vaihtaa siihen takaisin itsestään.
- **Lätkä-Lab (NHL + Liiga):** `scripts/lab-hockey.mjs`. NHL:n ottelutapahtumista lasketaan oma xG-malli (etäisyys, kulma, laukaustyyppi, paluukiekot, hyökkäykset), joka kalibroidaan kauden maaleihin. Liigasta käytetään Liigan omia tilastoja ja xG:tä. Blackhawksille oma osio. Data: `lab/hockey.json`, otteluvälimuisti `lab/hockey-cache.json`. Labin yläreunassa on Football / Hockey -valitsin.
- **Ottelunäkymä:** ottelua klikkaamalla aukeaa tapahtumat, tilastot, kokoonpanot, maalivideot (NHL, Liiga) ja YouTube-koosteet. `scripts/game-details.mjs` kirjoittaa jokaisesta lähipäivien ottelusta tiedoston `games/<sarja>_<id>.json`; valmiit ottelut luetaan seuraavilla ajoilla julkaistulta sivustolta.
- **Päivänvalitsin ja joukkuesivut:** `scripts/schedule-days.mjs` hakee ESPN:n tulokset päivä kerrallaan kauden alusta 30 päivää eteenpäin (menneet päivät vain kerran, arkisto `days/archive.json`) ja kirjoittaa `days/*.json` sekä `teams/*.json`. Joukkuetta klikkaamalla aukeaa sen ottelut, tulokset ja tulevat pelit.
- **Fantasy Premier League:** Valioliigan pelaajien puolustustilastot ja Optan xG.
- **StatsBomb open data:** Leverkusenin kausi 2023/24 (valmiiksi laskettu tiedostoon `lab/studio.json`). StatsBomb pyytää mainitsemaan lähteen ja käyttämään heidän logoaan, kun datan pohjalta julkaistaan jotain. Lataa logo StatsBombin Media Packista ja tallenna se nimellä `lab/statsbomb-logo.png`, niin se näkyy oppitunneissa automaattisesti.

Haluatko hakea syvädatan heti? **Actions → Update data and publish → Run workflow**, ja ruksaa *Hae Labin syvädata heti uudelleen*.

## Käyttöönotto (noin 15 min)

1. Luo ilmainen tili osoitteessa github.com (jos sinulla ei vielä ole).
2. Oikean yläkulman **+** → **New repository**. Nimeksi esim. `rink-and-pitch`, valitse **Public** ja paina **Create repository**.
3. Pura zip-tiedosto koneellesi. Valitse uudessa repossa **uploading an existing file** ja raahaa **zipin sisältö** (ei itse kansiota) sivulle. Paina **Commit changes**.
4. Tarkista, että repossa näkyy kansio `.github/workflows`. Jos ei näy (Mac piilottaa pisteellä alkavat kansiot), luo tiedosto käsin: **Add file → Create new file**, nimeksi `.github/workflows/update.yml`, liitä sisältö zipin samasta tiedostosta ja tallenna. Tee sama tiedostolle `keepalive.yml`.
5. **Settings → Pages → Build and deployment → Source:** valitse **GitHub Actions**.
6. **Actions**-välilehti → hyväksy työnkulut, jos GitHub kysyy → valitse **Update data and publish** → **Run workflow**. Ensimmäinen ajo kestää 2-3 minuuttia, koska Labin syvädata haetaan ensimmäistä kertaa.
7. Sovellus löytyy osoitteesta `https://KÄYTTÄJÄNIMESI.github.io/rink-and-pitch/` (näkyy myös Settings → Pages).
8. Avaa osoite puhelimessa ja lisää se kotinäytölle:
   - **iPhone (Safari):** Jaa-painike → **Lisää Koti-valikkoon**
   - **Android (Chrome):** kolme pistettä → **Lisää aloitusnäyttöön**

## Päivitys aiemmasta versiosta

Jos Rink & Pitch on jo käytössä, lataa repoon nämä uudet ja muuttuneet tiedostot (**Add file → Upload files**, samat polut kuin zipissä):

- uudet: `lab.html`, `lab.webmanifest`, `lab/studio.json`, `scripts/build-lab.mjs`, `scripts/lab-config.mjs`
- muuttuneet: `index.html`, `scripts/build-data.mjs`, `scripts/config.mjs`, `.github/workflows/update.yml`, `README.md`

Kansiot (`lab/`, `scripts/`, `.github/workflows/`) säilyvät, kun raahaat zipin sisällön kerralla. Aja sen jälkeen **Run workflow** kerran.

## Muokkaaminen

- `scripts/config.mjs`: Rink & Pitchin liigat, suosikkijoukkueet, uutislähteet, avainsanat ja Liigan ottelumäärä.
- `scripts/lab-config.mjs`: Labin sarjat, suosikkijoukkue, päivitysväli ja manageriaikakausien päivämäärät. Tarkista uusimpien managerien aloituspäivät ja korjaa tarvittaessa.

Muokkaa tiedostoa suoraan GitHubissa (kynä-ikoni) ja tallenna. Muutos päivittyy sovellukseen seuraavassa ajossa.

## Jos jokin ei toimi

- **Rink & Pitchin Today-näkymän** ja **Labin United-näkymän** alareunassa näkyy, mitkä lähteet toimivat viimeisimmässä päivityksessä.
- **Actions-välilehdeltä** näet jokaisen ajon lokin. Rivi `failed:` kertoo, mikä lähde ei vastannut.
- Yksittäinen rikkinäinen lähde ei kaada muuta sovellusta. Jos Labin haku epäonnistuu kokonaan, edellinen data jää voimaan.
- ESPN:n, Liigan, Understatin ja FPL:n rajapinnat ovat julkisia mutta dokumentoimattomia, joten niiden muoto voi joskus muuttua. Silloin kyseinen osio tyhjenee, kunnes skripti päivitetään.

## Huomioita

- Repo on julkinen, joten kuka tahansa osoitteen tietävä voi avata sivun. Siinä ei ole mitään henkilökohtaista tietoa suosikkijoukkueita lukuun ottamatta.
- GitHub voi viivästyttää ajastettuja ajoja ruuhka-aikoina, joten päivitysväli vaihtelee käytännössä 15-30 minuutin välillä.
- `keepalive.yml` tekee kerran kuussa pienen commitin, koska GitHub pysäyttää ajastetut ajot 60 päivän hiljaisuuden jälkeen.


## Viikkokatsaus ja pelaajavertailu

- **Viikkokatsaus:** `scripts/weekly.mjs` kokoaa joka päivityksessä edellisen kokonaisen viikon (ma–su Suomen aikaa) suosikkijoukkueista: tulokset, maalit, parhaat pelaajat otteluraporteista, NHL:ssä xG laukausdatasta, sarjasijoituksen muutos ja tämän viikon ottelut. Today-näkymässä kortti näkyy ylhäällä maanantaista keskiviikkoon ja muulloin taitettuna suosikkien alla. Sijoitushistoria (35 päivää) kulkee mukana `weekly.json`-tiedostossa.
- **Pelaajavertailu:** pelaajasivulla "Compare with another player". Toinen pelaaja haetaan nimellä tai valitaan saman roolin joukkuetovereista. Vertailussa kauden luvut, per peli / per 90 -tahdit, rooli joukkueessa (peliaika ja maaliosuus) ja viimeiset 10 ottelua (NHL). Osoite `#pc/<joukkue>/<pelaaja>/<joukkue>/<pelaaja>` on jaettavissa.
- **Suomalaiset NHL:ssä:** jos NHL:n tilastopalvelu ei vastaa, lista kootaan joukkueiden rostereista (syntymämaa FIN) ja joukkuetilastoista.

## Värit ja livetulos

Sovellus ja Lab vaihtavat värimaailmaa lajin mukaan (jääkiekko jäänsininen, jalkapallo vihertävä) ja seuraavat puhelimen tummaa tai vaaleaa tilaa. Kun peli on käynnissä ja sovellus on auki, tulos haetaan suoraan selaimessa ESPN:ltä ja Liigalta noin 45 sekunnin välein.
