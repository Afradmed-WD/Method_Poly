# Méthode Polytechnique

Plateforme de partage pour les étudiants de l'École Polytechnique : cours, résumés, TP + solutions, tests, examens précédents et consignes, classés par module (Semestre 7 déjà configuré).

Réalisé par **Mohamed Afrad**.

## Fonctionnalités
- Inscription et connexion réservées aux adresses **@e-polytechnique.ma**
- Le **premier compte inscrit** devient administrateur (peut supprimer n'importe quelle ressource)
- Ajout de modules et de ressources (texte et/ou fichier jusqu'à 50 Mo), avec le nom de l'auteur
- Notifications (cloche) quand un autre membre ajoute quelque chose
- Recherche par titre, contenu, module, année ou auteur

## Lancer en local
```
npm install
npm start
```
Puis ouvrir http://localhost:3000 (Node.js 22.5 ou plus).

## Mettre en ligne sur Railway
1. Sur https://railway.app : se connecter avec GitHub → **New Project** → **Deploy from GitHub repo** → choisir ce dépôt.
2. Dans le service : **Settings → Volumes → Add Volume**, chemin de montage : `/data`.
3. Dans **Variables**, ajouter :
   - `DATA_DIR` = `/data`
   - `SESSION_SECRET` = une longue phrase aléatoire (gardez-la secrète)
4. **Settings → Networking → Generate Domain** pour obtenir le lien public (`xxx.up.railway.app`).
5. Ouvrir le lien et s'inscrire en premier pour devenir administrateur.

À chaque `git push` sur GitHub, Railway redéploie automatiquement. Les comptes et fichiers restent dans le volume `/data`.

## Données
Tout est dans `data/` (ou `DATA_DIR`) : base SQLite `afrad-drop.db` + dossier `uploads/`. Ce dossier n'est pas envoyé sur GitHub ; sauvegardez-le.
