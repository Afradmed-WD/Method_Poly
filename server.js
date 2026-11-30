// Méthode Polytechnique — plateforme de partage
// Cours, résumés, TP + solutions, exercices, examens précédents, consignes.
const express = require('express');
const cookieSession = require('cookie-session');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const EMAIL_DOMAIN = 'e-polytechnique.ma';
const EMAIL_RE = /^[a-z0-9._%+-]+@e-polytechnique\.ma$/;
// En ligne : DATA_DIR doit pointer vers un disque persistant (ex. /data sur Railway)
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Secret de session ----------
const secretFile = path.join(DATA_DIR, 'secret.key');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'));
const SECRET = process.env.SESSION_SECRET || fs.readFileSync(secretFile, 'utf8');

// ---------- Base de données ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'afrad-drop.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    fullname TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS modules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    semester TEXT NOT NULL,
    credits INTEGER,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    year TEXT,
    content TEXT,
    file_name TEXT,
    file_path TEXT,
    file_size INTEGER,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// Migration : connexion par email
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email')) {
  db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email)');
}
// Migration : notifications (dernier id de ressource vu par l'utilisateur)
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'notif_seen_id')) {
  db.exec('ALTER TABLE users ADD COLUMN notif_seen_id INTEGER NOT NULL DEFAULT 0');
}

const SEED = [
  ['INF4011', 'Qualité du logiciel', 4],
  ['INF4021', 'Base de données NoSQL', 4],
  ['INF4041', 'Technologies Web avancées', 4],
  ['INF4051', 'Technologies mobile sous Android', 4],
  ['INF4031', 'Réseaux et Télécoms', 4],
  ['LAG4011', 'Anglais 5 : Parcours personnalisé', 2],
  ['LAG4012', 'Français 5 : Parcours personnalisé', 2],
  ['SKL4011', 'Intelligence Artificielle', null],
];
const insMod = db.prepare('INSERT OR IGNORE INTO modules (code, name, semester, credits) VALUES (?, ?, ?, ?)');
for (const [code, name, cr] of SEED) insMod.run(code, name, 'Semestre 7', cr);

// ---------- Icônes (SVG trait, style Lucide) ----------
const ICONS = {
  cap: '<path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  flask: '<path d="M9 3h6"/><path d="M10 3v6.5L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9.5V3"/><path d="M7 15h10"/>',
  check: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  pencil: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
  exam: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6"/><path d="M9 16h4"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V17h14v-1.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  clip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  checks: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
};
const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

const TYPES = {
  cours:    { label: 'Cours',       icon: 'book' },
  resume:   { label: 'Résumé',      icon: 'file' },
  tp:       { label: 'TP (énoncé)', icon: 'flask' },
  solution: { label: 'Solution TP', icon: 'check' },
  exercice: { label: 'Test',        icon: 'pencil' },
  exam:     { label: 'Examen',      icon: 'exam' },
  consigne: { label: 'Consigne',    icon: 'pin' },
};
const typeOf = (k) => TYPES[k] || { label: k, icon: 'clip' };

// Couleur propre à chaque module (fixe pour le S7, calculée pour les nouveaux)
const MOD_COLORS = {
  INF4011: '#2563eb', INF4021: '#16a34a', INF4031: '#ea580c', INF4041: '#7c3aed',
  INF4051: '#0d9488', LAG4011: '#dc2626', LAG4012: '#db2777', SKL4011: '#ca8a04',
};
const PALETTE = ['#2563eb', '#16a34a', '#ea580c', '#7c3aed', '#0d9488', '#dc2626', '#db2777', '#ca8a04', '#0891b2', '#4f46e5', '#65a30d', '#c2410c'];
const modColor = (code) => MOD_COLORS[code] || PALETTE[[...String(code)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length];

// ---------- Uploads ----------
const ALLOWED_EXT = /\.(pdf|docx?|pptx?|xlsx?|txt|md|zip|rar|7z|png|jpe?g|gif|webp|java|py|js|ts|c|cpp|h|sql|html|css|ipynb|kt|xml|json)$/i;
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ALLOWED_EXT.test(file.originalname)),
});

// ---------- App ----------
const app = express();
app.use(express.urlencoded({ extended: false }));
app.use('/static', express.static(path.join(__dirname, 'public')));
app.use(cookieSession({ name: 'mp', keys: [SECRET], maxAge: 30 * 24 * 3600 * 1000, sameSite: 'lax', httpOnly: true }));

app.use((req, res, next) => {
  res.locals.user = req.session.uid ? db.prepare('SELECT id, email, fullname, is_admin, notif_seen_id FROM users WHERE id = ? AND email IS NOT NULL').get(req.session.uid) : null;
  if (req.session.uid && !res.locals.user) req.session.uid = null;
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(16).toString('hex');
  next();
});

function requireLogin(req, res, next) {
  if (!res.locals.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
function checkCsrf(req, res, next) {
  if (!req.body || req.body._csrf !== req.session.csrf) return res.status(403).send(page(res, 'Erreur', '<div class="card"><h2>Session expirée</h2><p>Rechargez la page et réessayez.</p></div>'));
  next();
}

// ---------- Helpers HTML ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (b) => (b == null ? '' : b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' Ko' : (b / 1048576).toFixed(1) + ' Mo');
const fmtDate = (d) => new Date(d.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const avatar = (n, cls = '') => `<span class="avatar ${cls}">${esc(initials(n))}</span>`;
const csrf = (req) => `<input type="hidden" name="_csrf" value="${esc(req.session.csrf)}">`;

// ---------- Notifications ----------
// Une notification = une ressource ajoutée par un autre membre. Non lue si son id > notif_seen_id.
const unreadCount = (u) => db.prepare('SELECT COUNT(*) AS n FROM resources WHERE id > ? AND (user_id IS NULL OR user_id != ?)').get(u.notif_seen_id, u.id).n;
const notifList = (u, limit) => db.prepare(`SELECT r.id, r.type, r.title, r.created_at, u.fullname, m.code, m.name AS module_name
  FROM resources r LEFT JOIN users u ON u.id = r.user_id JOIN modules m ON m.id = r.module_id
  WHERE r.user_id IS NULL OR r.user_id != ? ORDER BY r.id DESC LIMIT ?`).all(u.id, limit);
const markAllRead = (u) => db.prepare('UPDATE users SET notif_seen_id = (SELECT COALESCE(MAX(id), 0) FROM resources) WHERE id = ?').run(u.id);

function timeAgo(d) {
  const s = Math.max(0, (Date.now() - new Date(d.replace(' ', 'T') + 'Z').getTime()) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `il y a ${Math.floor(s / 86400)} j`;
  return fmtDate(d);
}
function notifItem(n, seenId) {
  const t = typeOf(n.type);
  return `<a class="notif ${n.id > seenId ? 'unread' : ''}" href="/r/${n.id}">
    ${avatar(n.fullname, 'sm')}
    <span><span class="ntext"><b>${esc(n.fullname || 'Un membre')}</b> a ajouté ${esc(t.label.toLowerCase())} <b>${esc(n.title)}</b></span>
    <small>${icon(t.icon)}${esc(n.code)} · ${timeAgo(n.created_at)}</small></span></a>`;
}
function bell(req, u) {
  const n = unreadCount(u);
  const items = notifList(u, 8);
  return `<details class="bell" id="bell">
    <summary class="iconbtn" title="Notifications" aria-label="Notifications">${icon('bell')}<span class="badge" id="bell-count" ${n ? '' : 'hidden'}>${n > 99 ? '99+' : n}</span></summary>
    <div class="bell-panel">
      <div class="bell-head"><b>Notifications</b>
        <form method="post" action="/notifications/read">${csrf(req)}<button class="linkbtn">${icon('checks')}Tout marquer comme lu</button></form></div>
      <div class="bell-list">${items.length ? items.map((i) => notifItem(i, u.notif_seen_id)).join('') : `<p class="bell-empty">${icon('bell', 'lg')}Aucune notification pour l'instant</p>`}</div>
      <a class="bell-all" href="/notifications">Voir toutes les notifications</a>
    </div>
  </details>`;
}

function page(res, title, body, opts = {}) {
  const u = res.locals.user;
  const req = res.req;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Méthode Polytechnique</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='20' fill='%23111'/><text x='50' y='64' font-family='Arial' font-weight='800' font-size='40' fill='%23fff' text-anchor='middle'>MP</text></svg>">
</head><body class="${opts.bare ? 'bare' : ''}">
${opts.bare ? '' : `<header class="topbar"><div class="wrap">
  <a class="brand" href="/"><span class="logo">${icon('cap')}</span><span><b>Méthode Polytechnique</b><small>Plateforme de partage</small></span></a>
  <form class="search" action="/search">${icon('search')}<input name="q" placeholder="Rechercher un cours, un TP, un examen…" value="${esc(opts.q || '')}"></form>
  ${u ? `<nav><a class="btn primary" href="/add">${icon('plus')}Ajouter</a>
    ${bell(req, u)}
    <span class="who">${avatar(u.fullname, 'sm')}<span><b>${esc(u.fullname)}</b><small>${esc(u.email)}</small></span></span>
    <a href="/logout" class="iconbtn" title="Déconnexion">${icon('logout')}</a></nav>` : ''}
</div></header>`}
<main class="wrap">${body}</main>
${u && !opts.bare ? `<script>
(function () {
  var bell = document.getElementById('bell'), badge = document.getElementById('bell-count');
  // Fermer le panneau en cliquant ailleurs
  document.addEventListener('click', function (e) { if (bell.open && !bell.contains(e.target)) bell.open = false; });
  // Ouvrir la cloche = notifications vues (le surlignage reste visible jusqu'au prochain chargement)
  bell.addEventListener('toggle', function () {
    if (!bell.open || badge.hidden) return;
    var tok = bell.querySelector('input[name=_csrf]').value;
    fetch('/notifications/read', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'fetch' }, body: '_csrf=' + encodeURIComponent(tok) })
      .then(function (r) { if (r.ok) badge.hidden = true; }).catch(function () {});
  });
  // Mise à jour automatique du compteur toutes les 30 s
  setInterval(function () {
    fetch('/notifications/count', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      badge.textContent = d.unread > 99 ? '99+' : d.unread;
      badge.hidden = !d.unread;
    }).catch(function () {});
  }, 30000);
})();
</script>` : ''}
${opts.bare ? '<p class="credit">Réalisé par <b>Mohamed Afrad</b></p>' : '<footer><div class="wrap"><span>Méthode Polytechnique · partagez, révisez, réussissez.</span><span>Réalisé par <b>Mohamed Afrad</b></span></div></footer>'}
</body></html>`;
}

function resourceRow(r) {
  const t = typeOf(r.type);
  return `<a class="res" href="/r/${r.id}">
    <span class="ico">${icon(t.icon)}</span>
    <span class="meta"><b>${esc(r.title)}</b>
      <small><span class="tag">${t.label}</span>${r.code ? `<span class="dim">${esc(r.code)}</span>` : ''}${r.year ? `<span class="dim">${icon('calendar')}${esc(r.year)}</span>` : ''}${r.file_name ? `<span class="dim">${icon('clip')}Fichier</span>` : ''}</small></span>
    <span class="by">${avatar(r.fullname, 'sm')}<span><small>Ajouté par</small><b>${esc(r.fullname || 'Utilisateur supprimé')}</b><small>${fmtDate(r.created_at)}</small></span></span>
  </a>`;
}

// ---------- Authentification ----------
app.get('/login', (req, res) => {
  if (res.locals.user) return res.redirect('/');
  const err = req.query.err ? `<p class="error">${esc(req.query.err)}</p>` : '';
  const tab = req.query.tab === 'signup' ? 'signup' : 'login';
  const next = esc(req.query.next || '/');
  res.send(page(res, 'Connexion', `
  <div class="auth">
    <div class="auth-hero">
      <span class="logo big">${icon('cap')}</span>
      <h1>Méthode<br>Polytechnique</h1>
      <p class="lead">La plateforme des étudiants de l'École Polytechnique pour partager et réviser ensemble.</p>
      <ul class="features">
        <li>${icon('file')}<span><b>Résumés de cours</b><small>L'essentiel de chaque module</small></span></li>
        <li>${icon('check')}<span><b>Solutions des TP</b><small>Corrections détaillées</small></span></li>
        <li>${icon('exam')}<span><b>Examens précédents</b><small>Sessions normales et rattrapages</small></span></li>
        <li>${icon('pin')}<span><b>Consignes & tests</b><small>Tout au même endroit</small></span></li>
      </ul>
    </div>
    <div class="auth-panel card">
      <div class="seg"><a href="/login?tab=login" class="${tab === 'login' ? 'on' : ''}">Connexion</a><a href="/login?tab=signup" class="${tab === 'signup' ? 'on' : ''}">S'inscrire</a></div>
      ${err}
      ${tab === 'login' ? `
      <form method="post" action="/login">
        <h2>Bon retour</h2><p class="muted">Connectez-vous avec votre email @${EMAIL_DOMAIN}</p>
        ${csrf(req)}<input type="hidden" name="next" value="${next}">
        <label>Email<span class="field">${icon('mail')}<input name="email" type="email" required autocomplete="email" placeholder="prenom.nom@${EMAIL_DOMAIN}"></span></label>
        <label>Mot de passe<span class="field">${icon('lock')}<input name="password" type="password" required autocomplete="current-password"></span></label>
        <button class="btn primary full">Se connecter</button>
        <p class="switch">Pas encore de compte ? <a href="/login?tab=signup">Créer un compte</a></p>
      </form>` : `
      <form method="post" action="/register">
        <h2>Créer un compte</h2><p class="muted">Réservé aux adresses <b>@${EMAIL_DOMAIN}</b></p>
        ${csrf(req)}
        <label>Nom complet<span class="field">${icon('user')}<input name="fullname" required maxlength="60" placeholder="Prénom Nom"></span></label>
        <label>Email de l'école<span class="field">${icon('mail')}<input name="email" type="email" required autocomplete="email" pattern="[A-Za-z0-9._%+\\-]+@e-polytechnique\\.ma" title="Utilisez votre adresse @${EMAIL_DOMAIN}" placeholder="prenom.nom@${EMAIL_DOMAIN}"></span></label>
        <label>Mot de passe <small>(6 caractères min.)</small><span class="field">${icon('lock')}<input name="password" type="password" required minlength="6" autocomplete="new-password"></span></label>
        <button class="btn primary full">S'inscrire</button>
        <p class="switch">Déjà inscrit ? <a href="/login?tab=login">Se connecter</a></p>
      </form>`}
    </div>
  </div>`, { bare: true }));
});

const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

app.post('/login', checkCsrf, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash))
    return res.redirect('/login?err=' + encodeURIComponent('Email ou mot de passe incorrect'));
  req.session.uid = u.id;
  res.redirect(safeNext(req.body.next));
});

app.post('/register', checkCsrf, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const fullname = String(req.body.fullname || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const password = String(req.body.password || '');
  const fail = (m) => res.redirect('/login?tab=signup&err=' + encodeURIComponent(m));
  if (!EMAIL_RE.test(email)) return fail(`Seules les adresses @${EMAIL_DOMAIN} sont acceptées`);
  if (!fullname) return fail('Indiquez votre nom complet');
  if (password.length < 6) return fail('Le mot de passe doit contenir au moins 6 caractères');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return fail('Un compte existe déjà avec cet email');
  const isFirst = db.prepare('SELECT COUNT(*) AS n FROM users WHERE email IS NOT NULL').get().n === 0;
  const maxId = db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM resources').get().m;
  const r = db.prepare('INSERT INTO users (username, email, fullname, password_hash, is_admin, notif_seen_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(email, email, fullname, bcrypt.hashSync(password, 10), isFirst ? 1 : 0, maxId);
  req.session.uid = Number(r.lastInsertRowid);
  res.redirect('/');
});

app.get('/logout', (req, res) => { req.session = null; res.redirect('/login'); });

app.use(requireLogin);

// ---------- Accueil ----------
app.get('/', (req, res) => {
  const mods = db.prepare(`SELECT m.*, COUNT(r.id) AS n FROM modules m LEFT JOIN resources r ON r.module_id = m.id
    GROUP BY m.id ORDER BY m.semester, m.code`).all();
  const statMap = Object.fromEntries(db.prepare('SELECT type, COUNT(*) AS n FROM resources GROUP BY type').all().map((s) => [s.type, s.n]));
  const recent = db.prepare(`SELECT r.*, u.fullname, m.code FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id ORDER BY r.id DESC LIMIT 8`).all();
  const nUsers = db.prepare('SELECT COUNT(*) n FROM users WHERE email IS NOT NULL').get().n;
  const bySem = {};
  for (const m of mods) (bySem[m.semester] ||= []).push(m);

  res.send(page(res, 'Accueil', `
  <section class="hero">
    <div><h1>Bonjour, ${esc(res.locals.user.fullname.split(' ')[0])}</h1>
    <p>Résumés, TP corrigés, examens précédents — tout pour réviser avec la Méthode Polytechnique.</p></div>
    <div class="hero-meta"><span>${icon('user')}${nUsers} membre${nUsers > 1 ? 's' : ''}</span><span>${icon('layers')}${mods.length} modules</span></div>
  </section>
  <div class="stats">${Object.entries(TYPES).map(([k, t]) => `<div>${icon(t.icon)}<b>${statMap[k] || 0}</b><small>${t.label}</small></div>`).join('')}</div>
  ${Object.entries(bySem).map(([sem, list]) => `
  <h2 class="section">${icon('folder')}${esc(sem)}</h2>
  <div class="grid">${list.map((m) => `<a class="mod" href="/m/${m.id}" style="--c:${modColor(m.code)}">
    <span class="mod-top"><span class="code">${esc(m.code)}</span>${m.credits ? `<span class="cr">${m.credits} crédits</span>` : ''}</span>
    <b>${esc(m.name)}</b>
    <small>${icon('layers')}${m.n} ressource${m.n > 1 ? 's' : ''}</small></a>`).join('')}
    <a class="mod add" href="/modules/new">${icon('plus', 'lg')}<b>Ajouter un module</b><small>Nouveau cours ou semestre</small></a>
  </div>`).join('')}
  <h2 class="section">${icon('clock')}Derniers ajouts</h2>
  <div class="list">${recent.length ? recent.map(resourceRow).join('') : `<p class="empty">${icon('folder', 'lg')}Aucune ressource pour le moment.<br><a href="/add">Soyez le premier à ajouter quelque chose</a></p>`}</div>
  `));
});

// ---------- Modules ----------
app.get('/modules/new', (req, res) => {
  res.send(page(res, 'Nouveau module', `
  <a class="back" href="/">${icon('back')}Tous les modules</a>
  <form method="post" action="/modules" class="card narrow">
    <h2>${icon('folder')}Ajouter un module</h2>${csrf(req)}
    <label>Code<input name="code" required maxlength="15" placeholder="INF4061"></label>
    <label>Nom de la matière<input name="name" required maxlength="100"></label>
    <div class="row2"><label>Semestre<input name="semester" required value="Semestre 7" maxlength="30"></label>
    <label>Crédits<input name="credits" type="number" min="0" max="30"></label></div>
    <button class="btn primary">${icon('plus')}Créer le module</button>
  </form>`));
});

app.post('/modules', checkCsrf, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase().slice(0, 15);
  const name = String(req.body.name || '').trim().slice(0, 100);
  const semester = String(req.body.semester || '').trim().slice(0, 30) || 'Semestre 7';
  const credits = req.body.credits ? parseInt(req.body.credits, 10) : null;
  if (!code || !name) return res.redirect('/modules/new');
  const existing = db.prepare('SELECT id FROM modules WHERE code = ?').get(code);
  if (existing) return res.redirect('/m/' + existing.id);
  const r = db.prepare('INSERT INTO modules (code, name, semester, credits, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(code, name, semester, Number.isFinite(credits) ? credits : null, res.locals.user.id);
  res.redirect('/m/' + r.lastInsertRowid);
});

app.get('/m/:id', (req, res) => {
  const m = db.prepare('SELECT m.*, u.fullname AS creator FROM modules m LEFT JOIN users u ON u.id = m.created_by WHERE m.id = ?').get(req.params.id);
  if (!m) return res.status(404).send(page(res, 'Introuvable', '<div class="card"><h2>Module introuvable</h2></div>'));
  const type = TYPES[req.query.type] ? req.query.type : null;
  const rows = db.prepare(`SELECT r.*, u.fullname FROM resources r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.module_id = ? ${type ? 'AND r.type = ?' : ''} ORDER BY r.id DESC`).all(...(type ? [m.id, type] : [m.id]));
  const counts = Object.fromEntries(db.prepare('SELECT type, COUNT(*) n FROM resources WHERE module_id = ? GROUP BY type').all(m.id).map((c) => [c.type, c.n]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  res.send(page(res, m.name, `
  <a class="back" href="/">${icon('back')}Tous les modules</a>
  <div class="mod-head" style="--c:${modColor(m.code)}"><div><span class="code">${esc(m.code)}</span><h1>${esc(m.name)}</h1>
    <p>${esc(m.semester)}${m.credits ? ' · ' + m.credits + ' crédits' : ''}${m.creator ? ` · ajouté par <b>${esc(m.creator)}</b>` : ''}</p></div>
    <a class="btn primary" href="/add?module=${m.id}${type ? '&type=' + type : ''}">${icon('plus')}Ajouter à ce module</a></div>
  <div class="tabs"><a href="/m/${m.id}" class="${!type ? 'on' : ''}">${icon('layers')}Tout <i>${total}</i></a>
    ${Object.entries(TYPES).map(([k, t]) => `<a href="/m/${m.id}?type=${k}" class="${type === k ? 'on' : ''}">${icon(t.icon)}${t.label} <i>${counts[k] || 0}</i></a>`).join('')}</div>
  <div class="list">${rows.length ? rows.map(resourceRow).join('') : `<p class="empty">${icon('folder', 'lg')}Rien ici pour l'instant.<br><a href="/add?module=${m.id}${type ? '&type=' + type : ''}">Ajoutez la première ressource</a></p>`}</div>
  `));
});

// ---------- Ressources ----------
app.get('/add', (req, res) => {
  const mods = db.prepare('SELECT * FROM modules ORDER BY semester, code').all();
  const selMod = String(req.query.module || '');
  const selType = TYPES[req.query.type] ? req.query.type : 'resume';
  const err = req.query.err ? `<p class="error">${esc(req.query.err)}</p>` : '';
  res.send(page(res, 'Ajouter', `
  <a class="back" href="/">${icon('back')}Retour</a>
  <form method="post" action="/add" enctype="multipart/form-data" class="card narrow">
    <h2>${icon('plus')}Ajouter une ressource</h2>
    <p class="muted">Elle sera visible par tous les membres, avec votre nom : <b>${esc(res.locals.user.fullname)}</b>.</p>${err}
    ${csrf(req)}
    <label>Type</label>
    <div class="typepick">${Object.entries(TYPES).map(([k, t]) => `<label><input type="radio" name="type" value="${k}" ${k === selType ? 'checked' : ''}><span>${icon(t.icon)}${t.label}</span></label>`).join('')}</div>
    <label>Module<select name="module_id" required>${mods.map((m) => `<option value="${m.id}" ${String(m.id) === selMod ? 'selected' : ''}>${esc(m.code)} — ${esc(m.name)}</option>`).join('')}</select></label>
    <label>Titre<input name="title" required maxlength="150" placeholder="Ex : Solution TP3 — MongoDB agrégations"></label>
    <label>Année / session <small>(optionnel)</small><input name="year" maxlength="30" placeholder="2025-2026, Rattrapage 2024…"></label>
    <label>Contenu / notes <small>(optionnel — résumé, consignes, correction…)</small><textarea name="content" rows="9" maxlength="100000"></textarea></label>
    <label>Fichier <small>(optionnel — PDF, Word, PPT, ZIP, image, code… 50 Mo max)</small><input type="file" name="file"></label>
    <button class="btn primary">${icon('plus')}Publier</button>
  </form>`));
});

app.post('/add', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) return res.redirect('/add?err=' + encodeURIComponent(err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop volumineux (50 Mo max)' : 'Erreur de téléversement'));
    next();
  });
}, checkCsrf, (req, res) => {
  const b = req.body;
  const mod = db.prepare('SELECT id FROM modules WHERE id = ?').get(b.module_id);
  const title = String(b.title || '').trim().slice(0, 150);
  const content = String(b.content || '').trim().slice(0, 100000);
  if (!mod || !TYPES[b.type] || !title || (!content && !req.file)) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.redirect('/add?err=' + encodeURIComponent('Ajoutez un titre et au moins un contenu texte ou un fichier (PDF, Office, ZIP, images, code).'));
  }
  const r = db.prepare(`INSERT INTO resources (module_id, type, title, year, content, file_name, file_path, file_size, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(mod.id, b.type, title, String(b.year || '').trim().slice(0, 30) || null,
    content || null, req.file ? req.file.originalname : null, req.file ? req.file.filename : null, req.file ? req.file.size : null, res.locals.user.id);
  res.redirect('/r/' + r.lastInsertRowid);
});

app.get('/r/:id', (req, res) => {
  const r = db.prepare(`SELECT r.*, u.fullname, u.email, m.code, m.name AS module_name FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id WHERE r.id = ?`).get(req.params.id);
  if (!r) return res.status(404).send(page(res, 'Introuvable', '<div class="card"><h2>Ressource introuvable</h2></div>'));
  const t = typeOf(r.type);
  const u = res.locals.user;
  const canDelete = u.is_admin || u.id === r.user_id;
  const isImg = r.file_name && /\.(png|jpe?g|gif|webp)$/i.test(r.file_name);
  const isPdf = r.file_name && /\.pdf$/i.test(r.file_name);
  res.send(page(res, r.title, `
  <a class="back" href="/m/${r.module_id}">${icon('back')}${esc(r.code)} · ${esc(r.module_name)}</a>
  <article class="card">
    <div class="res-head"><span class="tag big">${icon(t.icon)}${t.label}</span>${r.year ? `<span class="tag light">${icon('calendar')}${esc(r.year)}</span>` : ''}</div>
    <h1>${esc(r.title)}</h1>
    <div class="author">${avatar(r.fullname)}<span><small>Ajouté par</small><b>${esc(r.fullname || 'Utilisateur supprimé')}</b><small>${esc(r.email || '')}${r.email ? ' · ' : ''}${fmtDate(r.created_at)}</small></span></div>
    ${r.content ? `<div class="content">${esc(r.content)}</div>` : ''}
    ${r.file_name ? `<div class="file"><span class="fname">${icon('clip')}<span>${esc(r.file_name)}<small>${fmtSize(r.file_size)}</small></span></span>
      <span>${isPdf || isImg ? `<a class="btn ghost" href="/files/${r.id}?inline=1" target="_blank">${icon('eye')}Ouvrir</a>` : ''}<a class="btn primary" href="/files/${r.id}">${icon('download')}Télécharger</a></span></div>
      ${isImg ? `<img class="preview" src="/files/${r.id}?inline=1" alt="">` : ''}
      ${isPdf ? `<iframe class="preview" src="/files/${r.id}?inline=1"></iframe>` : ''}` : ''}
    ${canDelete ? `<form method="post" action="/r/${r.id}/delete" onsubmit="return confirm('Supprimer définitivement cette ressource ?')">${csrf(req)}<button class="btn danger">${icon('trash')}Supprimer</button></form>` : ''}
  </article>`));
});

app.post('/r/:id/delete', checkCsrf, (req, res) => {
  const r = db.prepare('SELECT * FROM resources WHERE id = ?').get(req.params.id);
  const u = res.locals.user;
  if (!r || !(u.is_admin || u.id === r.user_id)) return res.status(403).send(page(res, 'Interdit', '<div class="card"><h2>Action non autorisée</h2></div>'));
  db.prepare('DELETE FROM resources WHERE id = ?').run(r.id);
  if (r.file_path) fs.unlink(path.join(UPLOAD_DIR, r.file_path), () => {});
  res.redirect('/m/' + r.module_id);
});

app.get('/files/:id', (req, res) => {
  const r = db.prepare('SELECT file_name, file_path FROM resources WHERE id = ?').get(req.params.id);
  if (!r || !r.file_path) return res.sendStatus(404);
  const full = path.join(UPLOAD_DIR, path.basename(r.file_path));
  const inline = req.query.inline && /\.(pdf|png|jpe?g|gif|webp)$/i.test(r.file_name);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (inline) { res.type(path.extname(r.file_name)); res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(r.file_name)}`); return res.sendFile(full); }
  res.download(full, r.file_name);
});

// ---------- Notifications ----------
app.get('/notifications/count', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ unread: unreadCount(res.locals.user) });
});

app.post('/notifications/read', checkCsrf, (req, res) => {
  markAllRead(res.locals.user);
  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true });
  let back = '/';
  try { back = new URL(req.get('Referer')).pathname; } catch {}
  res.redirect(safeNext(back));
});

app.get('/notifications', (req, res) => {
  const u = res.locals.user;
  const seen = u.notif_seen_id;
  const items = notifList(u, 100);
  const nNew = items.filter((i) => i.id > seen).length;
  markAllRead(u);
  res.locals.user = { ...u, notif_seen_id: Number.MAX_SAFE_INTEGER }; // badge vide sur cette page
  res.send(page(res, 'Notifications', `
  <a class="back" href="/">${icon('back')}Accueil</a>
  <div class="card narrow notif-page">
    <h2>${icon('bell')}Notifications</h2>
    <p class="muted">${nNew ? `${nNew} nouvelle${nNew > 1 ? 's' : ''} depuis votre dernière visite` : 'Vous êtes à jour'}</p>
    <div class="bell-list">${items.length ? items.map((i) => notifItem(i, seen)).join('') : `<p class="bell-empty">${icon('bell', 'lg')}Aucune notification pour l'instant</p>`}</div>
  </div>`));
});

// ---------- Recherche ----------
app.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const like = '%' + q.replace(/[%_]/g, '') + '%';
  const rows = q ? db.prepare(`SELECT r.*, u.fullname, m.code FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id
    WHERE r.title LIKE ? OR r.content LIKE ? OR m.name LIKE ? OR m.code LIKE ? OR r.year LIKE ? OR u.fullname LIKE ? ORDER BY r.id DESC LIMIT 100`).all(like, like, like, like, like, like) : [];
  res.send(page(res, 'Recherche', `
  <h2 class="section">${icon('search')}Résultats pour « ${esc(q)} » <small>${rows.length}</small></h2>
  <div class="list">${rows.length ? rows.map(resourceRow).join('') : `<p class="empty">${icon('search', 'lg')}Aucun résultat.</p>`}</div>`, { q }));
});

app.listen(PORT, () => console.log(`Méthode Polytechnique en ligne : http://localhost:${PORT}`));
