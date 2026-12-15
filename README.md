# Global Scheduler pour Homey Pro

[![Tests](https://github.com/chrisdecagnes/homey-global-schleduler/actions/workflows/ci.yml/badge.svg)](https://github.com/chrisdecagnes/homey-global-schleduler/actions/workflows/ci.yml)
![Homey SDK 3](https://img.shields.io/badge/Homey-SDK%203-2E7D5B)
![Homey Pro 2023](https://img.shields.io/badge/Homey%20Pro-2023-2E7D5B)
[![Licence MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

Application Homey qui programme vos appareils selon un **calendrier jour / heure**. Elle gère les prises connectées (chauffe-eau, diffuseur de parfum, anti-moustique…), les lumières à variateur, les stores et les volets roulants, quels que soient leur marque et leur protocole (Zigbee, Z-Wave, Wi-Fi, Somfy RTS…).

Elle s'inspire du planificateur de l'application [Heating Control](https://homey.app/fr-fr/app/app.mskg.homey-heating/) : des programmes avec des plages horaires par jour, un mode vacances et des cartes Flow. Depuis la version 2.0, elle tient aussi compte des **habitants** ([UserPlan](https://homey.app/a/fr.cpistre.userplan)) et de la **saison réelle, de la canicule et des alertes météo** ([SeasonPlan](https://homey.app/a/fr.cpistre.seasonplan)).

*English summary below.*

<p align="center">
  <img src="docs/screenshots/programme.png" width="260" alt="Programme d'un chauffe-eau">
  <img src="docs/screenshots/store.png" width="260" alt="Programme d'un store">
  <img src="docs/screenshots/ajout-appareil.png" width="260" alt="Ajout d'un appareil avec recherche">
</p>

## Fonctionnalités

### Programmes et plages horaires

- Chaque programme a son **onglet**, et un même appareil peut avoir **plusieurs programmes**, par exemple « Chauffe-eau été » et « Chauffe-eau hiver », ou « Volet salon » et « Volet salon-canicule ».
- Une **plage** se définit par des jours (L M M J V S D, ou les raccourcis Lun–Ven, Week-end et Tous les jours), une heure de début et une heure de fin. Une plage comme 22:00 → 02:00 se termine le lendemain.
- La **période de validité** peut être toute l'année, le printemps, l'été, l'automne, l'hiver ou des dates au choix. Les dates des quatre saisons se règlent dans Réglages › Saisons. Avec SeasonPlan, un programme peut suivre la **saison réelle** au lieu des dates.
- Un programme se **duplique** en un clic (⧉) et s'active ou se désactive avec son **interrupteur ON/OFF**. Un nouveau programme est créé désactivé.
- Une **frise hebdomadaire** montre l'état prévu, avec un trait rouge à l'heure actuelle.

### Types d'appareils gérés

| Appareil | Capacités Homey | Actions par plage |
|---|---|---|
| Prise, interrupteur | `onoff` | ON pendant la plage, OFF en dehors |
| Lumière à variateur | `dim` (+ `onoff`) | Intensité normale ou réglée en % |
| Store, volet roulant | `windowcoverings_state`, `windowcoverings_set` | Au début et à la fin : Haut, Bas ou Ouverture en % (100 % = ouvert, 0 % = fermé) |
| Store à lames | `windowcoverings_tilt_set` | Inclinaison des lames en % |
| Store / volet Fibaro | classe store ou volet + `dim` | Comme un store, la position passant par `dim` |
| Volet Somfy RTS avec position (ex. app *somfy-rts-position*) | `windowcoverings_state`, `windowcoverings_set` | Haut, Bas ou Ouverture en % |
| Volet ouvert/fermé (ex. RTS simple) | `windowcoverings_state` ou `windowcoverings_closed` | Haut / Bas |

Seules les actions que l'appareil sait faire sont proposées. Une option « Inverser le sens » existe pour les stores dont l'échelle est inversée (si vous raisonnez en occultation, 70 % d'occultation = 30 % d'ouverture).

### Comportement

- **Changements d'état :** à chaque début ou fin de plage, l'appareil reçoit une seule commande.
- **Enregistrement :** un programme modifié est appliqué dès que vous l'enregistrez.
- **Démarrage :** une option remet les appareils dans l'état prévu au redémarrage de Homey.
- **Mode vacances / pause :** sans limite, jusqu'à une date ou pendant N jours. À la reprise, chaque appareil retrouve son état prévu.
- **Présence :** mode Automatique (présence des utilisateurs Homey), Présent ou Absent. Chaque programme peut être suspendu quand personne n'est à la maison, en éteignant, montant ou descendant l'appareil.
- **Heure :** le fuseau horaire de Homey est utilisé, et le passage à l'heure d'été ou d'hiver est pris en compte.

### Habitants (UserPlan) — depuis 2.0

Un programme peut ne tourner que selon l'état des habitants donné par l'app UserPlan : **télétravail**, présent, absent, endormi, réveillé ou en congés. La condition porte sur un habitant précis, sur au moins un habitant, ou sur tous. Quand elle n'est pas remplie, le programme peut ne rien commander, ou éteindre / monter / descendre l'appareil.

Exemple : allumer la prise du bureau seulement les jours de télétravail, ou ouvrir davantage le volet de la chambre quand on y travaille.

Sans UserPlan (ou sans habitant), la condition est ignorée et le programme tourne normalement.

### Saison réelle, canicule et alertes météo (SeasonPlan) — depuis 2.0

- **Saison réelle :** un programme peut suivre la saison donnée par SeasonPlan (dates météo et températures) au lieu des dates fixes.
- **Programme canicule :** un interrupteur « Programme canicule » rend le programme actif **seulement pendant une canicule**. Il a alors la priorité sur les autres programmes des mêmes appareils (voir *Priorités*). Hors canicule, il est en attente.
- **Alertes météo :** pendant une alerte (vent, orage, pluie, neige, grand froid, gel, crues…), le programme peut remonter / descendre le store ou éteindre / allumer l'appareil, avec une avance réglable et un niveau d'alerte minimal. À la fin de l'alerte, l'état prévu est réappliqué.

Sans SeasonPlan, les dates des saisons (Réglages › Saisons) sont utilisées, et la canicule est considérée comme absente. Quand UserPlan ou SeasonPlan ne sont pas installées, l'Aperçu les propose (boutons Installer, carte masquable).

### Priorités entre programmes d'un même appareil — 2.1

Quand plusieurs programmes actifs commandent le même appareil, celui qui a la condition la plus précise l'emporte :

1. **⛈️ Alerte météo** en cours sur un programme (protection contre le vent, l'orage…) ;
2. **🔥 Programme canicule**, pendant une canicule ;
3. **👤 Programme « habitants »** (télétravail, présent…) quand sa condition est remplie ;
4. **Programme normal.**

Dès qu'une de ces situations commence ou s'arrête, le programme suivant dans l'ordre reprend la main immédiatement et renvoie son état prévu. L'Aperçu affiche alors par exemple « 🔥 Canicule · « Volet salon-canicule » a la priorité » ou « 👤 « Volet parent-télétravail » a la priorité en ce moment ».

Un avertissement ⚠️ ne s'affiche que si deux programmes de même niveau commandent le même appareil sur la même période, car ils risquent alors réellement de se contredire. C'est aussi le cas pour un programme « habitants » réglé pour commander quelque chose (éteindre, descendre…) quand sa condition n'est pas remplie.

### Appareil changé hors programme — 2.0, enrichi en 2.1

Global Scheduler repère les changements faits en dehors de lui (interrupteur mural, appli Homey, Flow, autre app, assistant vocal) sur les prises, lumières, **volets et stores**. Trois comportements au choix, par programme (Options) :

| Option | Effet |
|---|---|
| **Respecter jusqu'au prochain changement** | Le changement est noté dans le journal ; le programme reprend la main à son prochain changement d'état. |
| **Reprendre la main après un délai** (2.1) | Pendant un délai réglable **en minutes** (1 à 1440, boutons 15 / 30 / 60 / 120 / 240 min), le programme ne commande plus l'appareil : ses changements prévus sont reportés. Ensuite il envoie la commande prévue à ce moment-là. Un nouveau réglage manuel relance le délai ; « Revenir au programme » l'annule. |
| **Remettre l'état prévu (après 30 s)** | L'état prévu est réappliqué, avec un garde-fou : au plus 4 remises en état par heure et par appareil, puis l'appareil est laissé tel quel (notification). |

Pendant un délai, l'Aperçu, l'éditeur et le widget affichent « ✋ Pris en main · reprise à HH:MM ». Le délai survit à un redémarrage de Homey.

**Volets et stores :** la position, la montée/descente et l'ouverture/fermeture sont surveillées (pas l'inclinaison des lames). Pendant les 2 minutes qui suivent une commande du programme, le volet est en course : ses positions intermédiaires ne comptent pas comme un changement manuel, et la position est comparée à 5 % près. Pour un volet Somfy RTS, un appui sur la télécommande Somfy n'est vu que si l'app qui gère le volet met à jour sa position.

### Flows en conflit — depuis 2.0

Global Scheduler analyse les Flows (standards et avancés) qui commandent les mêmes appareils que vos programmes, les signale dans l'éditeur et dans Réglages, et peut vous prévenir par notification d'un nouveau Flow en conflit ou quand le garde-fou est atteint.

### Interface

- **Quatre onglets :** Aperçu (mode, état de chaque programme, alertes, habitants, saison), Programmes (édition), Minuteries (2.2) et Réglages (présence, saisons, vacances, Flows, journal).
- **Filtre et tri :** les programmes se filtrent par appareil et se trient par ordre de création, nom, appareil ou état.
- **Langue :** l'interface est en français ou en anglais, selon la langue de Homey.
- **Onglets de programmes :** des flèches ◀ ▶ les font défiler, et le bouton « ＋ Appareil » reste toujours visible.
- **Ajout d'un appareil :** une zone de recherche filtre la liste par nom, pièce ou type. Le nom du programme est pré-rempli avec celui de l'appareil.
- **Boutons :** 💾 Enregistrer et 🗑 Supprimer pour chaque programme et chaque plage. Une pastille orange signale les modifications non enregistrées.
- **Test et suivi :** des boutons permettent de tester l'appareil (Allumer / Éteindre ou Haut / Bas) et de revenir au programme. Le journal se filtre (tout, commandes, hors programme, erreurs) et affiche ✅ ou le message d'erreur renvoyé par Homey.
- **Actualisation :** l'état se rafraîchit toutes les 30 s sans perdre la position dans la page ni refermer les panneaux Options et Journal (2.1).

### Minuteries — 2.2

Une minuterie s'attache à un appareil ON/OFF (prise, module de radiateur, chauffe-eau…). Quand son **mode minuterie** est actif, l'appareil s'éteint tout seul après la durée choisie (5 à 180 min), chaque fois qu'il est allumé : interrupteur mural, appli Homey, widget, Flow ou programme Global Scheduler. Exemple : le radiateur de la salle de bain s'arrête 30 min après avoir été allumé.

- La minuterie **passe avant les programmes** : elle éteint l'appareil même si un programme le veut allumé, et le programme reprend la main à son prochain changement d'état.
- Une nouvelle durée relance le décompte en cours. Désactiver le mode minuterie arrête le décompte sans éteindre l'appareil.
- Le décompte survit à un redémarrage de Homey ; un appareil trouvé allumé au démarrage lance sa minuterie.
- Les minuteries se gèrent dans l'onglet **Minuteries** et avec le widget **Minuterie** (bouton marche/arrêt, compte à rebours, durée −/+, interrupteur « Mode minuterie »). Choisissez l'appareil dans les réglages du widget : la minuterie est créée au besoin.

Cette fonction remplace l'app HeatingSdb : il n'y a plus d'appareil virtuel, on commande directement l'appareil réel.

### Widget de tableau de bord

<img src="docs/screenshots/widget.png" width="240" align="right" alt="Widget Programmes">
<img src="docs/screenshots/minuterie.png" width="240" align="right" alt="Widget Minuterie">

Le widget **Programmes** s'ajoute à un tableau de bord Homey (Homey 12.3 ou plus récent). Il affiche chaque programme avec son état actuel (ON, OFF, Ouverture 40 %…) et son prochain changement, ainsi qu'un interrupteur pour l'activer ou le désactiver. Il signale aussi une alerte météo, une suspension (personne à la maison, habitants) ou une prise en main manuelle (« ✋ Pris en main · reprise à HH:MM »). Les boutons 🏖️ Vacances / Reprendre et ⟳ Réappliquer complètent le tout, et l'affichage se met à jour en temps réel.

Un menu permet de filtrer les programmes par appareil. Ses réglages permettent de choisir l'appareil affiché par défaut, d'afficher tous les programmes ou seulement ceux qui sont actifs, et de masquer le menu ou les boutons. Le paramétrage des plages horaires se fait toujours dans la page de réglages de l'app : Homey ne permet pas encore d'ouvrir cette page depuis un widget.

<br clear="right">

### Cartes Flow

| Type | Carte |
|---|---|
| Déclencheur | Un programme a commandé un appareil (jetons : programme, appareil, état, action) |
| Condition | Le programme X est / n'est pas actif |
| Condition | Le mode vacances est / n'est pas actif |
| Condition | Quelqu'un est / n'est pas à la maison |
| Action | Activer / Désactiver un programme |
| Action | Réappliquer tous les programmes maintenant (annule aussi les prises en main en cours) |
| Action | Activer le mode vacances, pendant N jours, ou l'arrêter |
| Action | Choisir le mode de présence (Automatique, Présent, Absent) |
| Déclencheur | La minuterie de [appareil] a démarré (jetons : appareil, durée) / est terminée (2.2) |
| Condition | Le mode minuterie de [appareil] est / n'est pas activé ; la minuterie de [appareil] est / n'est pas en cours (2.2) |
| Action | Allumer [appareil] pendant X minutes ; régler la minuterie ; activer / désactiver le mode minuterie (2.2) |

## Installation

### Prérequis

- Une **Homey Pro** (2023 ou plus récente), Homey 12.3 ou plus récent.
- **Node.js 22 ou plus** sur votre ordinateur ([nodejs.org](https://nodejs.org)).
- Un compte Athom (le même que pour l'application Homey).
- Facultatif : les apps gratuites **UserPlan** et **SeasonPlan**.

### Sous Windows, en un double-clic

Le paquet d'installation (`global-scheduler-<version>-installation.zip`) contient `INSTALLER.bat`. Décompressez-le, puis double-cliquez sur `INSTALLER.bat` : il vérifie Node.js, installe la CLI Homey si besoin, installe les dépendances (avec un nouvel essai en cas d'échec) puis envoie l'app sur votre Homey. Voir `LISEZMOI-INSTALLATION.txt`. Ces fichiers ne font pas partie de l'app publiée.

### En ligne de commande

```bash
# 1. CLI Homey (les avertissements "deprecated" sont normaux)
npm install -g homey --allow-scripts=sharp,protobufjs,ssh2

# 2. Récupérer le projet
git clone https://github.com/chrisdecagnes/homey-global-schleduler.git
cd homey-global-schleduler
npm install

# 3. Se connecter et installer sur la Homey
homey login
homey app validate
homey app install        # ou : homey app run  (mode développement avec logs)
```

Sous Windows, si PowerShell refuse d'exécuter `homey`, lancez `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. Les programmes déjà enregistrés sont conservés lors d'une mise à jour.

### Configuration

Dans l'application Homey, ouvrez **Réglages → Apps → Global Scheduler → Configurer l'app**. Cliquez sur **＋ Appareil**, choisissez l'appareil, nommez le programme, réglez les plages puis appuyez sur 💾.

Exemples :

- **Chauffe-eau en heures creuses :** « Chauffe-eau hiver », valable du 1er octobre au 31 mai : 05:30 → 07:30 du lundi au vendredi, et 22:00 → 02:00 le week-end ; « Chauffe-eau été », valable du 1er juin au 30 septembre : 13:00 → 15:00 tous les jours.
- **Volet de chambre :** « Volet parent » (programme normal) ouvre à 8:00 et ferme à 21:00 ; « Volet parent-télétravail » (condition habitants : télétravail, ne rien commander sinon) ouvre à 70 % ; « Volet parent-canicule » (interrupteur Programme canicule) ferme à 20 % l'après-midi. En canicule, c'est lui qui commande, même un jour de télétravail.
- **Lampe du salon allumée à la main le soir :** option « Reprendre la main après un délai » à 60 min. La lampe reste comme vous l'avez laissée pendant une heure, puis le programme renvoie l'état prévu.

## Développement

```bash
npm install
npm test          # tests unitaires et d'intégration (Homey simulé), sans box
homey app run     # exécute l'app sur votre Homey avec les logs en direct
```

| Fichier | Rôle |
|---|---|
| `app.js` | Moteur : tick à chaque minute, priorités entre programmes, application des actions, changements hors programme et prises en main, pause, saisons, cartes Flow, API |
| `lib/schedule.js` | Calculs purs : heure locale, état prévu, prochain changement, saisons, migration des anciens formats |
| `lib/context.js` | Lecture et règles UserPlan / SeasonPlan : habitants, saison réelle, canicule, alertes météo |
| `lib/flows.js` | Analyse des Flows qui commandent les mêmes appareils |
| `lib/timers.js` | Minuteries (2.2) : écoute ON/OFF, décomptes, extinction, état pour le widget |
| `api.js` | API Web utilisée par la page de réglages |
| `settings/index.html` | Interface de configuration (onglets, plages, frise, options, journal), traduite FR / EN |
| `widgets/programmes/` | Widget de tableau de bord (page `public/index.html`, API `api.js`, aperçus) |
| `widgets/minuterie/` | Widget « Minuterie » (2.2) |
| `app.json` | Manifeste Homey (permission `homey:manager:api` pour piloter les appareils des autres apps) |
| `locales/` | Textes FR / EN du moteur, du widget et des cartes Flow |
| `test/` | Tests `node:test` avec un Homey simulé |

Réglages enregistrés par l'app : `plans` (programmes), `holds` (prises en main en cours, 2.1), `timers` et `timer_ends` (minuteries et décomptes en cours, 2.2), `history` (journal), `pause`, `mode`, `seasons`, `notify_external`. Les formats des anciennes versions sont convertis automatiquement au démarrage ; les nouveaux champs d'un programme (`external`, `externalDelay`, `heat`, `occupants`, `weather`, `seasonSource`) ont des valeurs par défaut sûres.

## Publication

Voir [docs/PUBLICATION.md](docs/PUBLICATION.md) (GitHub Desktop et Homey App Store). En bref :

```bash
homey app validate --level publish
homey app publish
```

Le dépôt GitHub doit être **public** : la page de l'app sur le Store renvoie vers son code source et ses issues. Relisez aussi les [consignes d'Athom](https://apps.developer.homey.app/app-store/guidelines) avant la soumission.

## Évolutions possibles

- Horaires relatifs au lever ou au coucher du soleil.
- Ordre de priorité canicule / habitants réglable.
- Langues supplémentaires (néerlandais, allemand…).

Les contributions sont les bienvenues : voir [CONTRIBUTING.md](CONTRIBUTING.md). L'historique des versions est dans [CHANGELOG.md](CHANGELOG.md).

## English summary

Global Scheduler is a Homey Pro (SDK 3) app that runs weekly time schedules for any on/off socket, dimmable light, blind or roller shutter (including Somfy RTS shutters with position). You can create several named schedules per device, each with a period of validity (all year, a season — dates adjustable — or custom dates). Schedules can be filtered by device, sorted, duplicated and switched on or off. Each time slot can switch on/off, set a light intensity in %, or move a blind (up, down, opening %, slats %).

Since 2.0 it works with **UserPlan** (run a schedule only when someone is teleworking, home, asleep, awake or on holiday) and **SeasonPlan** (real season, heatwave, weather alerts: e.g. raise the blinds before strong wind). Changes made outside the app are detected and logged, and Flows that control the same devices are reported.

Version 2.2 adds **timers**: any on/off device (e.g. a bathroom heater) switches itself off after a chosen time every time it is switched on, with a « Timer » dashboard widget, a « Timers » tab and Flow cards. The timer comes before schedules.

Version 2.1 adds: a **“take over again after a delay”** option (in minutes) when a device is changed by hand, also for shutters and blinds; a clear **priority between schedules** of the same device (weather alert > heatwave > occupants > normal schedule), so a heatwave or teleworking schedule no longer triggers a conflict warning; a simple **“Heatwave schedule”** switch; and an automatic refresh that keeps your scroll position while editing.

The app also has presence modes (automatic, home, away), a holiday mode, a weekly timeline, test buttons, a command log, a dashboard widget with a device filter, and Flow cards. Install it with `INSTALLER.bat` (Windows) or `homey app install` (see above). The whole app (settings page, widget, Flow cards) is available in English and French and follows the Homey language.

## Licence

[MIT](LICENSE) © 2026 Christophe Pistre
