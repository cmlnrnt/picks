# Top picks des analystes

App web interne qui suit au jour le jour la performance des top picks de chaque analyste de l'équipe equity research, et la compare au CAC Mid & Small. Chaque analyste l'ouvre sur son téléphone, voit le classement, et ajoute ou retire ses titres ; les modifications sont partagées avec toute l'équipe.

- Une seule page HTML, CSS et JavaScript, sans framework. Graphique dessiné à la main en canvas, calculs de performance codés à la main.
- Page générée par un script Python (`build.py`).
- Installable sur l'écran d'accueil et utilisable hors ligne (service worker + manifeste).
- Chiffrée dans le navigateur : AES-GCM 256 bits, clé dérivée du mot de passe par PBKDF2-SHA256 (600 000 itérations). Sur GitHub Pages, seule la page de mot de passe est lisible ; l'app, les portefeuilles et les cours sont chiffrés.
- Testée automatiquement à la taille d'un iPhone 15 avec Playwright.
- Gratuit : GitHub Pages, GitHub Actions (illimité sur un dépôt public), Yahoo Finance et Euronext.

## Comment ça marche

| Élément | Où | Rôle |
|---|---|---|
| `docs/index.html` | GitHub Pages | Page de mot de passe + app chiffrée |
| `docs/data/picks.enc.json` | dépôt | Analystes et titres (chiffré) |
| `docs/data/prices.enc.json` | dépôt | Cours de clôture depuis le 31/12 (chiffré) |
| `.github/workflows/prices.yml` | GitHub Actions | Télécharge les cours toutes les 15 min en séance, et à la demande (bouton « Actualiser ») |
| `.github/workflows/build.yml` | GitHub Actions | Reconstruit la page chiffrée avec les secrets du dépôt |

Quand un analyste ajoute ou retire un titre, l'app réécrit `picks.enc.json` dans le dépôt via l'API GitHub (avec un jeton rangé dans la partie chiffrée), puis relance le téléchargement des cours. Si deux personnes écrivent en même temps, l'app relit le fichier et rejoue la modification. Hors ligne, la modification attend le retour du réseau.

### Calcul de la performance

- Base 0 % à la clôture du 31 décembre 2025.
- Pondération égale entre les titres à chaque ajout ou retrait, puis portefeuille laissé libre jusqu'au changement suivant. Sans changement en cours d'année, la performance du portefeuille est la moyenne des performances de ses titres.
- Un titre ajouté entre au cours de clôture du jour de l'ajout (ou de la séance suivante si le marché est fermé). Un titre retiré sort au cours de clôture du jour du retrait ; sa performance reste comptée jusque-là.
- Cours de clôture hors dividendes, comme le CAC 40 et le CAC Mid & Small « prix ».

### Sources de cours

- Actions et CAC 40 (`^FCHI`) : Yahoo Finance. Le CAC 40 sert seulement de calendrier de bourse ; il n'est pas affiché.
- CAC Mid & Small : Yahoo n'en donne que le cours du jour (`^MS190`). L'historique vient d'Euronext (ISIN QS0010989133).
- Pour ajouter un autre indice (CAC Mid 60, CAC Small…), ajouter une ligne dans `benchmarks` de `scripts/seed.py` avant la mise en place.

## Mise en place (une fois, 10 minutes)

1. **Dépôt public** sur GitHub contenant ce dossier. Public est nécessaire pour GitHub Pages gratuit ; le contenu sensible est chiffré.
2. **Choisir le mot de passe de l'équipe** : 4 ou 5 mots au hasard (ex. `girafe-tableur-octobre-voile`). Le chiffrement est solide, mais un mot de passe court peut être deviné par force brute puisque le fichier est public.
3. **Créer un jeton GitHub** : Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
   - Repository access : *Only select repositories* → ce dépôt.
   - Permissions : *Contents* → Read and write ; *Actions* → Read and write.
   - Expiration : la plus longue possible ; noter la date pour le renouveler.
4. **Ajouter deux secrets** au dépôt : Settings → Secrets and variables → Actions → New repository secret.
   - `APP_PASSWORD` : le mot de passe de l'équipe.
   - `GH_WRITE_TOKEN` : le jeton de l'étape 3.
5. **Lancer la construction** : onglet Actions → « Construire » → Run workflow. Au premier lancement, il crée les 10 analystes de démonstration, télécharge les cours et chiffre la page.
6. **Activer GitHub Pages** : Settings → Pages → Source *Deploy from a branch* → branche `main`, dossier `/docs`.
7. **Envoyer l'adresse** (`https://<compte>.github.io/<dépôt>/`) et le mot de passe aux analystes. Sur iPhone : Safari → Partager → *Sur l'écran d'accueil*.

Les noms et les titres de démonstration se remplacent depuis l'app (fiche analyste → « Modifier le nom ou le secteur », « Ajouter un titre », « Retirer »). « Ajouter un analyste » est en bas du classement.

## Travailler en local

```bash
pip install cryptography pillow fonttools brotli playwright
export APP_PASSWORD='mot de passe de test'
python scripts/seed.py            # données de démonstration (une fois)
python scripts/update_prices.py   # cours réels
python build.py                   # docs/index.html (sans jeton : mode local)
python -m http.server -d docs 8000
python tests/test_iphone.py       # parcours complet à la taille d'un iPhone
python tests/test_sync.py         # synchronisation d'équipe (API GitHub simulée)
```

Changer le mot de passe : `OLD_PASSWORD='ancien' APP_PASSWORD='nouveau' python scripts/rekey.py`, pousser `docs/data/`, mettre à jour le secret `APP_PASSWORD`, relancer « Construire ».

## Limites connues

- Yahoo Finance et Euronext sont des sources gratuites sans contrat de service : si l'une change son format, le script de cours le signale dans l'app (« Cours non mis à jour ») sans effacer l'historique.
- GitHub déclenche les tâches planifiées avec quelques minutes de retard aux heures chargées. Le bouton « Actualiser » relance la mise à jour à la demande (environ une minute).
- Tout porteur du mot de passe peut modifier tous les portefeuilles. Chaque modification est un commit daté dans l'historique du dépôt.
