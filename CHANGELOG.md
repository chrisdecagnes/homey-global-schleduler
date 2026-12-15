# Journal des versions

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le projet utilise le [versionnage sémantique](https://semver.org/lang/fr/).

## [2.2.0] — 15 décembre 2026
### Ajouté
- **Minuteries** (reprise et fin de l'app HeatingSdb) : une minuterie s'attache à un appareil ON/OFF réel (prise, module de radiateur…). Mode minuterie actif : à chaque passage à ON (interrupteur, appli Homey, widget, Flow, programme), l'appareil s'éteint après la durée choisie (5 à 180 min, par pas de 5). Une nouvelle durée relance un décompte en cours. Le décompte survit à un redémarrage de Homey ; un appareil trouvé allumé au démarrage lance sa minuterie.
- **Priorité** : la minuterie passe avant les programmes. Elle éteint l'appareil même si un programme le veut allumé ; le programme reprend la main à son prochain changement. Ses commandes ne comptent pas comme « changées hors programme » (ni remise en état, ni prise en main).
- **Widget « Minuterie »** : bouton marche/arrêt, compte à rebours et heure d'arrêt, durée −/+, interrupteur « Mode minuterie ». L'appareil se choisit dans les réglages du widget ; la minuterie est créée au besoin.
- Onglet **« Minuteries »** dans la page de l'app (ajouter, durée, mode, supprimer) et entrées ⏲ dans le journal.
- Cartes Flow : déclencheurs « La minuterie de … a démarré / est terminée » ; conditions « Le mode minuterie de … est activé », « La minuterie de … est en cours » ; actions « Allumer … pendant X minutes » (même sans mode minuterie), « Régler la minuterie de … », « Activer / Désactiver le mode minuterie de … ».
- Réglages enregistrés : `timers` (configuration) et `timer_ends` (décomptes en cours).
### Modifié (certification Athom)
- Description de l'app réécrite en slogan : « Votre maison suit votre rythme, automatiquement ».
- Aperçus des widgets Programmes et Minuterie redessinés en formes simples, sans texte, clair et sombre, fond transparent.
- Toutes les cartes Flow ont une aide (hint), notamment présence, mode vacances et réapplication.
- `engines.node` passe à `>=22`, comme l'exige homey-api 3.21 ; tests automatiques GitHub sous Node 22.

## [2.1.0] — 14 décembre 2026
### Ajouté
- **Reprendre la main après un délai** : nouvelle option « Appareil changé hors programme ». Après un changement manuel, le programme ne commande plus l'appareil pendant un délai réglable **en minutes** (1 à 1440 ; boutons 15, 30, 60, 120, 240 min). Ses changements prévus sont reportés, puis il envoie la commande prévue à ce moment-là. Un nouveau réglage manuel relance le délai ; « Revenir au programme », la carte Flow « Réappliquer » et la fin du mode vacances l'annulent. Le délai survit à un redémarrage de Homey (réglage `holds`).
- Affichage « ✋ Pris en main · reprise à HH:MM » dans l'Aperçu, l'éditeur et le widget ; entrées ⏳ « commande reportée » et « reprise après délai » dans le journal.
- Les options « Appareil changé hors programme » s'appliquent aussi aux **volets roulants et stores** : position, montée/descente et ouvert/fermé sont surveillés (pas l'inclinaison des lames). Les positions intermédiaires pendant les 2 minutes de course qui suivent une commande sont ignorées ; la position est comparée à 5 % près.
- **Ordre de priorité entre programmes d'un même appareil** : alerte météo > programme canicule (pendant une canicule) > programme « habitants » (condition remplie) > programme normal. Le programme suivant reprend la main dès qu'une situation prioritaire commence ou s'arrête. L'Aperçu indique quel programme a la priorité.
- Installateur Windows `INSTALLER.bat` / `installer.ps1` et `LISEZMOI-INSTALLATION.txt` dans le paquet d'installation (exclus du paquet publié).
### Modifié
- L'option canicule devient un interrupteur **« Programme canicule »** (actif seulement pendant une canicule). L'ancien réglage « Jamais en canicule » reste respecté et signalé.
- L'avertissement « les programmes risquent de se contredire » ne s'affiche plus entre un programme canicule ou « habitants » et un programme normal : une ligne d'information indique la priorité à la place.
### Corrigé
- Canicule et télétravail actifs en même temps : les deux programmes se cédaient mutuellement la main et l'appareil ne recevait plus aucune commande.
- L'actualisation automatique (toutes les 30 s) ne fait plus remonter la page pendant l'édition et ne referme plus les panneaux Options et Journal.

## [2.0.1]
### Ajouté
- L'Aperçu propose les applications gratuites UserPlan et SeasonPlan quand elles ne sont pas installées (boutons Installer, carte masquable). Global Scheduler fonctionne aussi sans elles.

## [2.0.0]
### Ajouté
- **UserPlan** : un programme peut ne tourner que si un habitant (ou tous) est en télétravail, présent, absent, endormi, réveillé ou en congés ; action au choix quand la condition n'est pas remplie.
- **SeasonPlan** : saison réelle au lieu des dates fixes, option canicule, **alertes météo** (vent, orage, pluie, neige, froid, gel, crues…) avec avance et niveau réglables, par exemple remonter les stores avant un coup de vent.
- **Changements hors programme** (prises et lumières) : notés dans le journal, et au choix respectés jusqu'au prochain changement ou corrigés après 30 s, avec un garde-fou (4 remises en état par heure et par appareil).
- Détection des **Flows** qui commandent les mêmes appareils, avec notification facultative.
- Journal détaillé et filtrable (commandes, hors programme, erreurs).

## [1.9.0]
### Ajouté
- Page de réglages en **anglais et en français**, affichée dans la langue de l'utilisateur Homey. Les libellés d'état (Haut / Up, Ouverture % / Open %…), les messages d'erreur et le journal des commandes suivent aussi la langue de Homey.
- Filtre par appareil et tri (ordre de création, nom, appareil, actifs d'abord) dans les onglets Aperçu et Programmes.
- Bouton ⧉ **Dupliquer** un programme (la copie est créée désactivée).
- Interrupteur **ON/OFF** dans l'éditeur de programme ; un nouveau programme est créé désactivé.
- Saisons **Printemps** et **Automne** ; dates des quatre saisons réglables dans Réglages › Saisons (les programmes qui utilisent une saison suivent ses dates).
- Widget : filtre par appareil (menu dans le widget et réglage « Appareil affiché »).
### Modifié
- Saisons par défaut : saisons météorologiques (printemps 1er mars – 31 mai, été 1er juin – 31 août, automne 1er sept. – 30 nov., hiver 1er déc. – 29 févr.). Les programmes existants gardent leurs dates.
- Les fichiers d'installation depuis un ordinateur (INSTALLER.bat, installer.ps1, LISEZMOI-INSTALLATION.txt) sont exclus du paquet publié (`.homeyignore`).
### Corrigé
- Les dates de saisons et le mode vacances en cours de saisie ne sont plus effacés par le rafraîchissement automatique de la page.

## [1.8.0]
### Ajouté
- Nouvelle interface en trois onglets : Aperçu, Programmes, Réglages.
- Modes de présence : Automatique (présence Homey), Présent, Absent, Vacances ; carte Flow « Choisir le mode de présence » et condition « Quelqu'un est à la maison ».
- Option « Personne à la maison » par programme : suspendre le programme (et éteindre / monter / descendre l'appareil) quand la maison est vide.

## [1.7.0]
### Ajouté
- Widget « Programmes » pour les tableaux de bord Homey : état actuel et prochain changement de chaque programme, interrupteur Actif, boutons Vacances / Reprendre et Réappliquer, mise à jour en temps réel.
### Modifié
- Compatibilité Homey ≥ 12.3.0 (requise pour les widgets).

## [1.6.1]
### Ajouté
- Zone de recherche (nom, pièce, type ; sans accents ni majuscules) en tête de la liste des appareils.

## [1.6.0]
### Ajouté
- Plusieurs programmes nommés pour un même appareil, nom pré-rempli avec celui de l'appareil.
- Période de validité par programme : toute l'année, été, hiver ou dates au choix (peut passer le 1er janvier).
- Avertissement quand deux programmes actifs commandent le même appareil sur la même période.

## [1.5.0]
### Ajouté
- Flèches ◀ ▶ pour faire défiler les onglets, bouton « ＋ Appareil » toujours visible.
- Boutons 💾 Enregistrer et 🗑 Supprimer pour chaque appareil.
- Stores et volets pilotés par la capacité `dim` (modules Fibaro) : « Intensité réglée en % ».

## [1.4.0]
### Ajouté
- Volets roulants, dont ceux qui sont seulement ouverts ou fermés (`windowcoverings_closed`). Type d'appareil affiché.

## [1.3.1]
### Modifié
- Store : intensité lumineuse = ouverture (100 % = ouvert, 0 % = fermé). Option « Inverser le sens ».

## [1.3.0]
### Ajouté
- Stores : actions Haut, Bas, Ouverture %, Lames % au début et à la fin de chaque plage.
- Lumières à variateur : intensité réglée en %.
- Jeton « Action » sur la carte Flow déclencheur.

## [1.2.0]
### Ajouté
- Bouton Enregistrer sur chaque plage, onglet « Nouvel appareil ».

## [1.1.0]
### Ajouté
- Un onglet par appareil, plages ON (début → fin), frise hebdomadaire, boutons de test, journal des commutations.
### Corrigé
- Sélection des jours, commande ON et affichage de la frise dans la page de réglages.

## [1.0.0]
- Première version : programmes ON/OFF par jour et par heure, mode vacances, cartes Flow.
