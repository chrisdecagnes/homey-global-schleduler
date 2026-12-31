# Contribuer

Merci de votre intérêt pour Global Scheduler !

## Signaler un problème

Ouvrez une [issue](../../issues/new/choose) en indiquant :

- la version de l'app et de Homey ;
- la marque et le modèle de l'appareil concerné, ainsi que l'app Homey qui le gère ;
- la ligne du **journal des commandes** (Réglages de l'app → 📋 Journal des commandes), surtout si elle contient une erreur ❌.

## Proposer une modification

1. Créez une branche à partir de `main`.
2. Installez les dépendances avec `npm install`, puis vérifiez que les tests passent avec `npm test`.
3. Si vous changez le moteur (`lib/schedule.js` ou `app.js`), ajoutez un test dans `test/`.
4. Testez sur une vraie Homey avec `homey app run`.
5. Ouvrez une pull request qui décrit le changement. Ajoutez une capture d'écran si l'interface change.

## Conventions

- Code JavaScript CommonJS compatible avec Node 16 (le runtime des apps Homey).
- La page de réglages (`settings/index.html`) est un fichier autonome, sans dépendance externe.
- Mettez à jour `CHANGELOG.md`, `.homeychangelog.json` et la version dans `app.json` et `package.json`.
