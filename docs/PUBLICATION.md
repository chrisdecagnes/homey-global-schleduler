# Publier le projet

## Sur GitHub (avec GitHub Desktop)

1. Dans GitHub Desktop, faites **File → Add local repository**, puis choisissez le dossier `global-scheduler`. Acceptez de créer le dépôt si on vous le propose.
2. Dans l'onglet **Changes**, vérifiez que tous les fichiers sont cochés, y compris `.gitignore`, `.homeychangelog.json` et `.github/…`.
3. Saisissez un **Summary**, par exemple `Global Scheduler v2.2.0`, puis cliquez sur **Commit to main**.
4. Cliquez sur **Publish repository** en **décochant** « Keep this code private ». Le dépôt doit être public pour le Homey App Store.
5. Sur github.com/chrisdecagnes/homey-global-schleduler, l'onglet **Actions** lance les tests automatiquement.
6. Pour créer une version : **Releases → Draft a new release**, tag `v2.2.0`, et copiez la section correspondante de `CHANGELOG.md`.

Pour les mises à jour suivantes : modifiez les fichiers, puis faites **Commit to main** et **Push origin**.

## Sur le Homey App Store

Depuis le dossier du projet (ou le paquet `global-scheduler-<version>-homey-store.zip` décompressé), dans PowerShell :

```powershell
npm install
homey login
homey app validate --level publish
homey app publish
```

`homey app publish` envoie l'app à Athom. Vous pouvez ensuite suivre la soumission sur [tools.developer.homey.app](https://tools.developer.homey.app), d'abord en **Test** (installable via un lien), puis en **Live** après la relecture d'Athom.

Pour chaque nouvelle version, mettez à jour `CHANGELOG.md`, `.homeychangelog.json` et la version dans `app.json` et `package.json`. Lors de `homey app publish`, la CLI propose aussi d'augmenter la version automatiquement.

## Fichiers exclus du paquet Homey

`.homeyignore` liste les fichiers qui ne doivent pas partir sur le Store : les aides à l'installation depuis un ordinateur (`INSTALLER.bat`, `installer.ps1`, `LISEZMOI-INSTALLATION.txt`), les tests, la documentation et les fichiers GitHub. Exigence de la certification Athom.

## Langues

L'app doit être entièrement traduite dans chaque langue annoncée (consigne 1.11 d'Athom). Les textes sont dans `locales/en.json` / `locales/fr.json` (moteur, widget, cartes Flow, `settings.lang`) et dans le dictionnaire `EN` de `settings/index.html` (page de réglages : le texte français sert de clé, la traduction anglaise est utilisée pour toute langue autre que le français).
