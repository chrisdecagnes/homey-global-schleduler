# Global Scheduler pour Homey Pro

[![Tests](https://github.com/chrisdecagnes/global-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/chrisdecagnes/global-scheduler/actions/workflows/ci.yml)
![Homey SDK 3](https://img.shields.io/badge/Homey-SDK%203-2E7D5B)
![Homey Pro 2023](https://img.shields.io/badge/Homey%20Pro-2023-2E7D5B)
[![Licence MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

Application Homey qui programme vos appareils selon un **calendrier jour / heure**. Elle gère les prises connectées (chauffe-eau, diffuseur de parfum, anti-moustique…), les lumières à variateur, les stores et les volets roulants, quels que soient leur marque et leur protocole (Zigbee, Z-Wave, Wi-Fi…).

Elle s'inspire du planificateur de l'application [Heating Control](https://homey.app/fr-fr/app/app.mskg.homey-heating/) : des programmes avec des plages horaires par jour, un mode vacances et des cartes Flow.

*English summary below.*

<p align="center">
  <img src="docs/screenshots/programme.png" width="260" alt="Programme d'un chauffe-eau">
  <img src="docs/screenshots/store.png" width="260" alt="Programme d'un store">
  <img src="docs/screenshots/ajout-appareil.png" width="260" alt="Ajout d'un appareil avec recherche">
</p>

## Fonctionnalités

### Programmes et plages horaires

- Chaque programme a son **onglet**, et un même appareil peut avoir **plusieurs programmes**, par exemple « Chauffe-eau été » et « Chauffe-eau hiver ».
- Une **plage** se définit par des jours (L M M J V S D, ou les raccourcis Lun–Ven, Week-end et Tous les jours), une heure de début et une heure de fin. Une plage comme 22:00 → 02:00 se termine le lendemain.
- La **période de validité** peut être toute l'année, le printemps, l'été, l'automne, l'hiver ou des dates au choix. Les dates des quatre saisons se règlent dans Réglages › Saisons. Le passage d'un programme à l'autre se fait automatiquement.
- Un programme se **duplique** en un clic (⧉) et s'active ou se désactive avec son **interrupteur ON/OFF**. Un nouveau programme est créé désactivé.
- Une **frise hebdomadaire** montre l'état prévu, avec un trait rouge à l'heure actuelle.

### Types d'appareils gérés

| Appareil | Capacités Homey | Actions par plage |
|---|---|---|
| Prise, interrupteur | `onoff` | ON pendant la plage, OFF en dehors |
| Lumière à variateur | `dim` (+ `onoff`) | Intensité normale ou réglée en % |
| Store, volet roulant | `windowcoverings_state`, `windowcoverings_set` | Au début et à la fin : Haut, Bas ou Intensité réglée en % (100 % = ouvert, 0 % = fermé) |
| Store à lames | `windowcoverings_tilt_set` | Inclinaison des lames en % |
| Store / volet Fibaro | classe store ou volet + `dim` | Comme un store, la position passant par `dim` |
| Volet ouvert/fermé (ex. RTS) | `windowcoverings_closed` | Haut / Bas |

Seules les actions que l'appareil sait faire sont proposées. Une option « Inverser le sens » existe pour les stores dont l'échelle est inversée.

### Comportement

- **Changements d'état :** à chaque début ou fin de plage, l'appareil reçoit une seule commande. Si vous le commandez à la main entre deux changements, votre choix est conservé jusqu'au changement suivant.
- **Enregistrement :** un programme modifié est appliqué dès que vous l'enregistrez.
- **Démarrage :** une option remet les appareils dans l'état prévu au redémarrage de Homey.
- **Mode vacances / pause :** sans limite, jusqu'à une date ou pendant N jours. À la reprise, chaque appareil retrouve son état prévu.
- **Présence :** mode Automatique (présence des utilisateurs Homey), Présent ou Absent. Chaque programme peut être suspendu quand personne n'est à la maison.
- **Heure :** le fuseau horaire de Homey est utilisé, et le passage à l'heure d'été ou d'hiver est pris en compte.

### Interface

- **Trois onglets :** Aperçu (mode, état de chaque programme), Programmes (édition) et Réglages (présence, saisons, vacances, journal).
- **Filtre et tri :** les programmes se filtrent par appareil et se trient par ordre de création, nom, appareil ou état.
- **Langue :** l'interface est en français ou en anglais, selon la langue de Homey.
- **Onglets de programmes :** des flèches ◀ ▶ les font défiler, et le bouton « ＋ Appareil » reste toujours visible.
- **Ajout d'un appareil :** une zone de recherche filtre la liste par nom, pièce ou type. Le nom du programme est pré-rempli avec celui de l'appareil.
- **Boutons :** 💾 Enregistrer et 🗑 Supprimer pour chaque programme et chaque plage. Une pastille orange signale les modifications non enregistrées.
- **Test et suivi :** des boutons permettent de tester l'appareil (Allumer / Éteindre ou Haut / Bas). Le journal des commandes affiche ✅ ou le message d'erreur renvoyé par Homey.
- **Conflits :** un avertissement s'affiche si deux programmes actifs commandent le même appareil sur la même période.

### Widget de tableau de bord

<img src="docs/screenshots/widget.png" width="240" align="right" alt="Widget Programmes">

Le widget **Programmes** s'ajoute à un tableau de bord Homey (Homey 12.3 ou plus récent). Il affiche chaque programme avec son état actuel (ON, OFF, Ouverture 40 %…) et son prochain changement, ainsi qu'un interrupteur pour l'activer ou le désactiver. Les boutons 🏖️ Vacances / Reprendre et ⟳ Réappliquer complètent le tout, et l'affichage se met à jour en temps réel.

Un menu permet de filtrer les programmes par appareil. Ses réglages permettent de choisir l'appareil affiché par défaut, d'afficher tous les programmes ou seulement ceux qui sont actifs, et de masquer le menu ou les boutons. Le paramétrage des plages horaires se fait toujours dans la page de réglages de l'app : Homey ne permet pas encore d'ouvrir cette page depuis un widget.

<br clear="right">

### Cartes Flow

| Type | Carte |
|---|---|
| Déclencheur | Un programme a commandé un appareil (jetons : programme, appareil, état, action) |
| Condition | Le programme X est / n'est pas actif |
| Condition | Le planificateur est / n'est pas en pause |
| Condition | Quelqu'un est / n'est pas à la maison |
| Action | Activer / Désactiver un programme |
| Action | Réappliquer tous les programmes maintenant |
| Action | Mettre en pause (vacances), Pause pendant N jours, Reprendre |
| Action | Choisir le mode de présence (Automatique, Présent, Absent) |

## Installation

### Prérequis

- Une **Homey Pro** (2023 ou plus récente).
- **Node.js 18 ou plus** sur votre ordinateur ([nodejs.org](https://nodejs.org)).
- Un compte Athom (le même que pour l'application Homey).

### Étapes

```bash
# 1. CLI Homey (les avertissements "deprecated" sont normaux)
npm install -g homey --allow-scripts=sharp,protobufjs,ssh2

# 2. Récupérer le projet
git clone https://github.com/chrisdecagnes/global-scheduler.git
cd global-scheduler
npm install

# 3. Se connecter et installer sur la Homey
homey login
homey app validate
homey app install        # ou : homey app run  (mode développement avec logs)
```

Sous Windows, si PowerShell refuse d'exécuter `homey`, lancez `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Configuration

Dans l'application Homey, ouvrez **Réglages → Apps → Global Scheduler → Configurer l'app**. Cliquez sur **＋ Appareil**, choisissez l'appareil, nommez le programme, réglez les plages puis appuyez sur 💾.

Exemple pour un chauffe-eau en heures creuses :

- « Chauffe-eau hiver », valable du 1er octobre au 31 mai : 05:30 → 07:30 du lundi au vendredi, et 22:00 → 02:00 le week-end.
- « Chauffe-eau été », valable du 1er juin au 30 septembre : 13:00 → 15:00 tous les jours.

## Développement

```bash
npm install
npm test          # tests unitaires et d'intégration (Homey simulé), sans box
homey app run     # exécute l'app sur votre Homey avec les logs en direct
```

| Fichier | Rôle |
|---|---|
| `app.js` | Moteur : tick à chaque minute, application des actions, pause, saisons, cartes Flow, API |
| `lib/schedule.js` | Calculs purs : heure locale, état prévu, prochain changement, saisons, migration des anciens formats |
| `api.js` | API Web utilisée par la page de réglages |
| `settings/index.html` | Interface de configuration (onglets, plages, frise, journal) |
| `widgets/programmes/` | Widget de tableau de bord (page `public/index.html`, API `api.js`, aperçus) |
| `app.json` | Manifeste Homey (permission `homey:manager:api` pour piloter les appareils des autres apps) |
| `locales/` | Textes FR / EN |
| `test/` | Tests `node:test` avec des simulations des modules `homey` et `homey-api` |

Les programmes sont stockés dans les réglages de l'app (`plans`). Les formats des anciennes versions sont convertis automatiquement au démarrage.

## Publication sur le Homey App Store (facultatif)

```bash
homey app validate --level publish
homey app publish
```

Le dépôt GitHub doit être **public** : la page de l'app sur le Store renvoie vers son code source et ses issues. Relisez aussi les [consignes d'Athom](https://apps.developer.homey.app/app-store/guidelines) avant la soumission.

## Évolutions possibles

- Horaires relatifs au lever ou au coucher du soleil.
- Minuterie « ON pendant X minutes » déclenchée par un Flow.
- Langues supplémentaires (néerlandais, allemand…).

Les contributions sont les bienvenues : voir [CONTRIBUTING.md](CONTRIBUTING.md).

## English summary

Global Scheduler is a Homey Pro (SDK 3) app that runs weekly time schedules for any on/off socket, dimmable light, blind or roller shutter. You can create several named schedules per device, each with a period of validity (all year, spring, summer, autumn, winter — season dates are adjustable — or custom dates). Schedules can be filtered by device, sorted, duplicated and switched on or off. Each time slot can switch on/off, set a light intensity in %, or move a blind (up, down, opening %, slats %). The app also has presence modes (automatic, home, away), a holiday mode, a weekly timeline, test buttons, a command log, a dashboard widget with a device filter, and Flow cards. Install it with `homey app install` (see above). The whole app (settings page, widget, Flow cards) is available in English and French and follows the Homey language.

## Licence

[MIT](LICENSE) © 2026 Christophe Pistre
