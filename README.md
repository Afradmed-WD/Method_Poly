# Méthode Polytechnique

Plateforme de partage pour les étudiants de l'École Polytechnique : cours, résumés, TP + solutions, tests, examens précédents et consignes, classés par module (Semestre 7 configuré ; Semestre 8 affiché « Bientôt disponible », activable par l'admin).

## Fonctionnalités
- **Accès par code PIN** : les visiteurs entrent un code partagé (4 à 8 chiffres) défini par l'admin dans la page Visiteurs ; le changer oblige tout le monde à entrer le nouveau. Tant qu'aucun code n'est défini, le site est fermé aux visiteurs.
- **Seul l'administrateur se connecte** (lien discret 🔒 en bas de page, mot de passe choisi à la première connexion) :
  ajouter, modifier (catégorie, module, titre, année, contenu, fichier) et supprimer des ressources, ajouter des modules,
  activer / désactiver un semestre (Semestre 8 « Bientôt disponible » par défaut)
- Les ajouts s'affichent « Ajouté par Méthode Polytechnique » (aucun nom personnel)
- Notifications (cloche) pour chaque visiteur quand une ressource est ajoutée
- Nombre de visiteurs en ligne ; l'admin voit les statistiques (en ligne, 24 h, 7 j, 30 j)
- Recherche par titre, contenu, module ou année
- Pages non indexées par les moteurs de recherche

## Lancer en local
```
npm install
npm start
```
Puis ouvrir http://localhost:3000 (Node.js 20 ou plus).
En local, la base de données (Postgres embarqué) et les fichiers sont dans `data/`.

## Mettre en ligne gratuitement : Vercel + Supabase

Vercel fait tourner le site (sans carte bancaire, sans mise en veille) ; Supabase garde la base de données et les fichiers.
Les fichiers sont envoyés directement du navigateur vers Supabase (URL signée), donc la limite de 4,5 Mo de Vercel ne s'applique pas.

### 1. Supabase (base de données + fichiers)
1. Sur https://supabase.com : **New project**, choisir un **mot de passe de base de données** (lettres et chiffres uniquement, le noter) et la région Europe.
2. **Connect** (en haut) → **Direct** → **Session pooler** → type **URI**. Copier l'URI et remplacer `[YOUR-PASSWORD]` par le mot de passe. C'est `DATABASE_URL`.
3. L'adresse du projet (`https://xxxx.supabase.co`) : c'est `SUPABASE_URL`.
4. **Project Settings → API Keys → Legacy API keys** : la clé `service_role` (**Reveal**). C'est `SUPABASE_SERVICE_KEY`.
   ⚠ Cette clé donne tous les droits : ne la mettez jamais dans le code ni sur GitHub.

Le bucket de fichiers `fichiers` est créé automatiquement au premier démarrage.

### 2. Vercel (le site)
1. Sur https://vercel.com : se connecter avec GitHub → **Add New… → Project** → importer `Method_Poly`.
2. Framework Preset : **Other** (ne rien changer d'autre).
3. **Environment Variables** : ajouter `DATABASE_URL`, `SUPABASE_URL` et `SUPABASE_SERVICE_KEY`.
4. **Deploy**. Le site est en ligne sur `https://method-poly.vercel.app` (ou un nom proche).
5. Cliquer sur le 🔒 en bas de page et choisir tout de suite le mot de passe administrateur. Puis, dans Visiteurs, définir le code PIN d'accès.

À chaque `git push` sur GitHub, Vercel redéploie automatiquement.

### Limites du gratuit
- Vercel (Hobby) : usage personnel / non commercial.
- Supabase : ~500 Mo de base, ~1 Go de fichiers, 50 Mo par fichier ; le projet se met en pause après ~1 semaine sans activité (le relancer depuis le tableau de bord).
