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
Puis ouvrir http://localhost:3000 (Node.js 20 ou plus).
En local, la base de données (Postgres embarqué) et les fichiers sont dans `data/`.

## Mettre en ligne gratuitement : Render + Supabase

### 1. Supabase (base de données + fichiers)
1. Sur https://supabase.com : **Start your project** → se connecter avec GitHub → **New project**.
   Choisir un nom, un **mot de passe de base de données** (le noter) et une région proche (ex. Europe).
2. Une fois le projet prêt, cliquer **Connect** (en haut) → onglet **Connection string** → **Session pooler**.
   Copier l'URI et remplacer `[YOUR-PASSWORD]` par le mot de passe choisi. C'est `DATABASE_URL`.
3. **Project Settings → Data API** : copier le **Project URL**. C'est `SUPABASE_URL`.
4. **Project Settings → API Keys** : copier la clé **secret** (ou `service_role`). C'est `SUPABASE_SERVICE_KEY`.
   ⚠ Cette clé donne tous les droits : ne la mettez jamais dans le code ni sur GitHub.

Le bucket de fichiers `fichiers` est créé automatiquement au premier démarrage.

### 2. Render (le serveur)
1. Sur https://render.com : se connecter avec GitHub → **New** → **Blueprint** → choisir le dépôt `Method_Poly`.
2. Render lit `render.yaml` et demande `DATABASE_URL`, `SUPABASE_URL` et `SUPABASE_SERVICE_KEY` : coller les 3 valeurs.
3. **Apply**. Après 2-3 minutes, le site est en ligne sur `https://methode-polytechnique.onrender.com` (ou un nom proche).
4. S'inscrire en premier pour devenir administrateur.

À chaque `git push` sur GitHub, Render redéploie automatiquement.

### Limites du gratuit
- Render : le site s'endort après ~15 min sans visite ; la première visite suivante prend ~30-60 s.
- Supabase : ~500 Mo de base, ~1 Go de fichiers ; le projet se met en pause après ~1 semaine sans activité (le relancer depuis le tableau de bord).
