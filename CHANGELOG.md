# Journal des versions

Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le projet utilise le [versionnage sémantique](https://semver.org/lang/fr/).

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
