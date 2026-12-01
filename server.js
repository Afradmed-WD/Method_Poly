// Méthode Polytechnique — plateforme de partage
// Cours, résumés, TP + solutions, tests, examens précédents, consignes.
//
// En ligne (Render) : base Postgres Supabase (DATABASE_URL) + fichiers dans Supabase Storage.
// En local : Postgres embarqué (PGlite) dans data/pgdata + fichiers dans data/uploads.
const express = require('express');
const cookieSession = require('cookie-session');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
// Connexion par nom d'utilisateur seul : 2 à 30 caractères (lettres, chiffres, espace, . _ -)
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,29}$/u;
const cleanName = (s) => String(s || '').normalize('NFC').trim().replace(/\s+/g, ' ');
const userKey = (s) => cleanName(s).toLowerCase(); // « Sara Benali » et « sara benali » = même compte

// Seul ce compte peut ajouter des ressources et des modules ; il est protégé par un mot de passe
const ADMIN_NAME = process.env.ADMIN_USERNAME || 'afradmed-WD';
const ADMIN_KEY = userKey(ADMIN_NAME);
// Nom affiché aux membres à la place du nom du compte admin (le vrai nom n'apparaît jamais côté membres)
const ADMIN_PUBLIC = process.env.ADMIN_DISPLAY_NAME || 'Méthode Polytechnique';
const shown = (name) => (name && userKey(name) === ADMIN_KEY ? ADMIN_PUBLIC : name);
const hashPw = (pw) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
};
const checkPw = (pw, stored) => {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = crypto.scryptSync(pw, salt, 64), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const MAX_FILE = 50 * 1024 * 1024;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

const HOSTED = !!(process.env.VERCEL || process.env.RENDER);

// ---------- Secret de session ----------
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // En ligne sans SESSION_SECRET : dérivé de la clé Supabase (secrète, stable entre les instances)
  if (process.env.SUPABASE_SERVICE_KEY) return crypto.createHash('sha256').update('mp-session:' + process.env.SUPABASE_SERVICE_KEY).digest('hex');
  if (HOSTED) {
    console.warn('⚠ SESSION_SECRET manquant : les sessions seront perdues à chaque redémarrage.');
    return crypto.randomBytes(32).toString('hex');
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const f = path.join(DATA_DIR, 'secret.key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(f, 'utf8');
}

// ---------- Base de données ----------
let pool;
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const getSetting = async (k) => (await one('SELECT v FROM settings WHERE k = $1', [k]))?.v || null;

async function initDb() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL);
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false }, max: process.env.VERCEL ? 2 : 5, idleTimeoutMillis: 10000 });
    console.log('Base de données : Postgres distant');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    pool = new PGlite(path.join(DATA_DIR, 'pgdata'));
    console.log('Base de données : Postgres local (data/pgdata)');
  }
  const schema = [
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      ukey TEXT UNIQUE,
      email TEXT UNIQUE,
      fullname TEXT NOT NULL,
      password_hash TEXT,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      notif_seen_id INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    `CREATE TABLE IF NOT EXISTS modules (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      semester TEXT NOT NULL,
      credits INTEGER,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL)`,
    `CREATE TABLE IF NOT EXISTS resources (
      id SERIAL PRIMARY KEY,
      module_id INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      year TEXT,
      content TEXT,
      file_name TEXT,
      file_path TEXT,
      file_size INTEGER,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    'CREATE INDEX IF NOT EXISTS resources_module ON resources(module_id)',
  ];
  for (const s of schema) await q(s);

  // Migration : connexion par nom d'utilisateur seul (plus d'email ni de mot de passe)
  await q('ALTER TABLE users ADD COLUMN IF NOT EXISTS ukey TEXT');
  await q('ALTER TABLE users ALTER COLUMN email DROP NOT NULL');
  await q('ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL');
  for (const u of await q('SELECT id, fullname FROM users WHERE ukey IS NULL ORDER BY id')) {
    const base = userKey(u.fullname) || 'membre';
    let key = base;
    for (let i = 2; await one('SELECT 1 FROM users WHERE ukey = $1', [key]); i++) key = `${base} ${i}`;
    await q('UPDATE users SET ukey = $1 WHERE id = $2', [key, u.id]);
  }
  await q('CREATE UNIQUE INDEX IF NOT EXISTS users_ukey ON users(ukey)');

  // Paramètres (mot de passe administrateur) ; seul le compte ADMIN_NAME est administrateur
  await q('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  await q('ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ');
  await q('ALTER TABLE resources ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ');
  await q('UPDATE users SET is_admin = (ukey = $1) WHERE is_admin <> (ukey = $1)', [ADMIN_KEY]);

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
  if ((await one('SELECT COUNT(*)::int AS n FROM modules')).n > 0) return;
  for (const [code, name, cr] of SEED)
    await q('INSERT INTO modules (code, name, semester, credits) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING', [code, name, 'Semestre 7', cr]);
}

// ---------- Stockage des fichiers ----------
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'fichiers';
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

function sbHeaders(extra = {}) {
  const h = { apikey: SB_KEY, ...extra };
  if (SB_KEY.startsWith('eyJ')) h.Authorization = 'Bearer ' + SB_KEY; // ancienne clé service_role (JWT)
  return h;
}

// Avec Supabase, les fichiers ne passent jamais par le serveur (limite de 4,5 Mo sur Vercel) :
// le navigateur les envoie directement grâce à une URL signée, et les téléchargements redirigent vers une URL signée.
const sbJson = async (method, p, body) => {
  const r = await fetch(`${SB_URL}/storage/v1${p}`, {
    method, headers: sbHeaders(body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { ok: r.ok, status: r.status, data, text };
};

const storage = SB_URL && SB_KEY ? {
  name: 'Supabase Storage',
  direct: true,
  async init() {
    const cfg = { id: BUCKET, name: BUCKET, public: false, file_size_limit: MAX_FILE };
    const r = await sbJson('GET', `/bucket/${BUCKET}`);
    if (r.ok) { await sbJson('PUT', `/bucket/${BUCKET}`, cfg); return; }
    const c = await sbJson('POST', '/bucket', cfg);
    if (!c.ok && !/already exists/i.test(c.text)) throw new Error(`Impossible de créer le bucket "${BUCKET}" : ${c.status} ${c.text}`);
    console.log(`Bucket "${BUCKET}" prêt dans Supabase Storage`);
  },
  // URL où le navigateur envoie le fichier (PUT), valable 2 h
  async signUpload(key) {
    const r = await sbJson('POST', `/object/upload/sign/${BUCKET}/${key}`);
    if (!r.ok || !r.data?.url) throw new Error(`Signature d'envoi refusée : ${r.status} ${r.text}`);
    return `${SB_URL}/storage/v1${r.data.url}`;
  },
  // Taille du fichier envoyé, ou null s'il n'existe pas
  async stat(key) {
    const r = await sbJson('POST', `/object/list/${BUCKET}`, { prefix: '', search: key, limit: 5 });
    const f = r.ok && Array.isArray(r.data) ? r.data.find((o) => o.name === key) : null;
    return f ? { size: Number(f.metadata?.size) || 0 } : null;
  },
  async signedUrl(key, downloadName) {
    const r = await sbJson('POST', `/object/sign/${BUCKET}/${key}`, { expiresIn: 600 });
    const u = r.data?.signedURL || r.data?.signedUrl;
    if (!r.ok || !u) return null;
    const full = `${SB_URL}/storage/v1${u}`;
    return downloadName ? `${full}${full.includes('?') ? '&' : '?'}download=${encodeURIComponent(downloadName)}` : full;
  },
  async del(key) {
    await fetch(`${SB_URL}/storage/v1/object/${BUCKET}`, {
      method: 'DELETE', headers: sbHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes: [key] }),
    }).catch(() => {});
  },
} : {
  name: 'disque local (data/uploads)',
  direct: false,
  async init() { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); },
  async put(key, buffer) { await fs.promises.writeFile(path.join(UPLOAD_DIR, key), buffer); },
  async send(res, key) {
    const full = path.join(UPLOAD_DIR, path.basename(key));
    if (!fs.existsSync(full)) return res.sendStatus(404);
    fs.createReadStream(full).pipe(res);
  },
  async del(key) { fs.promises.unlink(path.join(UPLOAD_DIR, path.basename(key))).catch(() => {}); },
};

const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
};
const mimeOf = (name) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';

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
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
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

// ---------- Uploads (en mémoire, puis envoyés au stockage) ----------
const ALLOWED_EXT = /\.(pdf|docx?|pptx?|xlsx?|txt|md|zip|rar|7z|png|jpe?g|gif|webp|java|py|js|ts|c|cpp|h|sql|html|css|ipynb|kt|xml|json)$/i;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE },
  fileFilter: (req, file, cb) => cb(null, ALLOWED_EXT.test(file.originalname)),
});

// ---------- App ----------
const app = express();
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
app.set('trust proxy', 1);
app.use(express.urlencoded({ extended: false }));
// public/ est servi tel quel (en local par Express, sur Vercel par le CDN) : public/static/style.css -> /static/style.css
app.use(express.static(path.join(__dirname, 'public')));
// Initialisation (base + stockage) une seule fois par démarrage — aussi sur Vercel où il n'y a pas de app.listen
let ready = null;
let stage = 'démarrage';
const init = () => (ready ||= (async () => {
  stage = 'base de données';
  await initDb();
  stage = 'stockage Supabase';
  await storage.init();
  stage = 'prêt';
  console.log('Fichiers :', storage.name);
})().catch((e) => { ready = null; throw e; }));

// Diagnostic : indique quelle partie échoue (base ou stockage), sans jamais afficher de secret
app.get('/healthz', async (req, res) => {
  try { await init(); res.send('ok'); }
  catch (e) {
    const msg = String(e.message || e).replace(/postgres(ql)?:\/\/[^\s]+/gi, '[DATABASE_URL]').replace(/eyJ[\w.-]+|sb_secret_\w+/g, '[clé]');
    res.status(500).type('text').send(`Erreur (${stage}) : ${msg}\nDATABASE_URL définie : ${!!process.env.DATABASE_URL} · SUPABASE_URL définie : ${!!SB_URL} · SUPABASE_SERVICE_KEY définie : ${!!SB_KEY}`);
  }
});
app.use(ah(async (req, res, next) => { await init(); next(); }));
app.use(cookieSession({
  name: 'mp', keys: [sessionSecret()], maxAge: 30 * 24 * 3600 * 1000, sameSite: 'lax', httpOnly: true,
  secure: HOSTED,
}));

app.use(ah(async (req, res, next) => {
  res.locals.user = req.session.uid ? await one(`SELECT id, fullname, is_admin, notif_seen_id,
    (last_seen IS NULL OR last_seen < now() - interval '1 minute') AS stale FROM users WHERE id = $1`, [req.session.uid]) : null;
  if (req.session.uid && !res.locals.user) req.session.uid = null;
  // Dernière activité (au plus une écriture par minute et par utilisateur) : sert à afficher qui est en ligne
  if (res.locals.user?.stale) await q('UPDATE users SET last_seen = now() WHERE id = $1', [res.locals.user.id]);
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(16).toString('hex');
  next();
}));

function requireLogin(req, res, next) {
  if (!res.locals.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}
// La liste des membres n'est visible que par l'administrateur (les autres voient seulement le nombre)
function requireAdmin(req, res, next) {
  if (res.locals.user?.is_admin) return next();
  res.status(403).send(page(res, 'Accès réservé', `<div class="card narrow"><h2>${icon('lock')}Accès réservé</h2><p class="muted">La liste des membres est réservée à l'administrateur.</p><a class="btn primary" href="/">Retour à l'accueil</a></div>`));
}
// Seul l'administrateur peut ajouter (ressources, modules, fichiers)
const canAdd = (u) => !!(u && u.is_admin);
function requireAdder(req, res, next) {
  if (canAdd(res.locals.user)) return next();
  if (req.path === '/upload-url') return res.status(403).json({ error: "Ajout réservé à l'administrateur" });
  res.status(403).send(page(res, 'Accès réservé', `<div class="card narrow"><h2>${icon('lock')}Accès réservé</h2><p class="muted">Seul l'administrateur peut ajouter des ressources et des modules. Vous pouvez consulter et télécharger tout le contenu.</p><a class="btn primary" href="/">Retour à l'accueil</a></div>`));
}
function checkCsrf(req, res, next) {
  if (!req.body || req.body._csrf !== req.session.csrf) return res.status(403).send(page(res, 'Erreur', '<div class="card"><h2>Session expirée</h2><p>Rechargez la page et réessayez.</p></div>'));
  next();
}

// ---------- Helpers HTML ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtSize = (b) => (b == null ? '' : b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' Ko' : (b / 1048576).toFixed(1) + ' Mo');
const fmtDate = (d) => new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Casablanca' });
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const avatar = (n, cls = '') => `<span class="avatar ${cls}">${esc(initials(n))}</span>`;
const csrf = (req) => `<input type="hidden" name="_csrf" value="${esc(req.session.csrf)}">`;

// ---------- Semestres désactivés ----------
// Un semestre désactivé s'affiche grisé « Bientôt disponible » : les membres ne voient ni ses modules ni ses ressources ;
// l'admin peut y préparer du contenu puis l'activer d'un clic.
const DEFAULT_DISABLED = ['Semestre 8'];
async function disabledSems() {
  const v = await getSetting('disabled_semesters');
  try { return v ? JSON.parse(v) : DEFAULT_DISABLED; } catch { return DEFAULT_DISABLED; }
}
const hiddenSems = async (u) => (u?.is_admin ? [] : await disabledSems()); // semestres cachés pour cet utilisateur
const semSort = (a, b) => a.localeCompare(b, 'fr', { numeric: true });

// ---------- Notifications ----------
// Une notification = une ressource ajoutée par un autre membre. Non lue si son id > notif_seen_id.
const unreadCount = async (u) => (await one(`SELECT COUNT(*)::int AS n FROM resources r JOIN modules m ON m.id = r.module_id
  WHERE r.id > $1 AND (r.user_id IS NULL OR r.user_id <> $2) AND m.semester <> ALL($3::text[])`, [u.notif_seen_id, u.id, await hiddenSems(u)])).n;
const notifList = async (u, limit) => q(`SELECT r.id, r.type, r.title, r.created_at, u.fullname, m.code
  FROM resources r LEFT JOIN users u ON u.id = r.user_id JOIN modules m ON m.id = r.module_id
  WHERE (r.user_id IS NULL OR r.user_id <> $1) AND m.semester <> ALL($3::text[]) ORDER BY r.id DESC LIMIT $2`, [u.id, limit, await hiddenSems(u)]);
const markAllRead = (u) => q('UPDATE users SET notif_seen_id = (SELECT COALESCE(MAX(id), 0) FROM resources) WHERE id = $1', [u.id]);

function timeAgo(d) {
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return `il y a ${Math.floor(s / 86400)} j`;
  return fmtDate(d);
}
function notifItem(n, seenId) {
  const t = typeOf(n.type);
  return `<a class="notif ${n.id > seenId ? 'unread' : ''}" href="/r/${n.id}">
    ${avatar(shown(n.fullname), 'sm')}
    <span><span class="ntext"><b>${esc(shown(n.fullname) || 'Un membre')}</b> a ajouté ${esc(t.label.toLowerCase())} <b>${esc(n.title)}</b></span>
    <small>${icon(t.icon)}${esc(n.code)} · ${timeAgo(n.created_at)}</small></span></a>`;
}
function bell(req, u, notif) {
  const { count: n, items } = notif || { count: 0, items: [] };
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
  ${u ? `<nav>${canAdd(u) ? `<a class="btn primary" href="/add">${icon('plus')}Ajouter</a>` : ''}
    ${u.is_admin ? `<a href="/membres" class="iconbtn" title="Membres">${icon('users')}</a>` : ''}
    ${bell(req, u, res.locals.notif)}
    <span class="who">${avatar(u.fullname, 'sm')}<span><b>${esc(u.fullname)}</b><small>${u.is_admin ? 'Administrateur' : 'Membre'}</small></span></span>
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
${opts.bare ? '' : '<footer><div class="wrap"><span>Méthode Polytechnique · partagez, révisez, réussissez.</span></div></footer>'}
</body></html>`;
}

// Rendu d'une page avec les notifications de l'utilisateur connecté
async function render(res, title, body, opts = {}) {
  const u = res.locals.user;
  if (u && !opts.bare && !res.locals.notif) res.locals.notif = { count: await unreadCount(u), items: await notifList(u, 8) };
  res.send(page(res, title, body, opts));
}

function resourceRow(r) {
  const t = typeOf(r.type);
  return `<a class="res" href="/r/${r.id}">
    <span class="ico">${icon(t.icon)}</span>
    <span class="meta"><b>${esc(r.title)}</b>
      <small><span class="tag">${t.label}</span>${r.code ? `<span class="dim">${esc(r.code)}</span>` : ''}${r.year ? `<span class="dim">${icon('calendar')}${esc(r.year)}</span>` : ''}${r.file_name ? `<span class="dim">${icon('clip')}Fichier</span>` : ''}</small></span>
    <span class="by">${avatar(shown(r.fullname), 'sm')}<span><small>Ajouté par</small><b>${esc(shown(r.fullname) || 'Utilisateur supprimé')}</b><small>${fmtDate(r.created_at)}</small></span></span>
  </a>`;
}

// ---------- Authentification ----------
app.get('/login', ah(async (req, res) => {
  if (res.locals.user) return res.redirect('/');
  const err = req.query.err ? `<p class="error">${esc(req.query.err)}</p>` : '';
  const next = esc(req.query.next || '/');
  // Étape mot de passe : uniquement pour le compte administrateur
  const adminStep = req.query.admin === '1';
  const hasPw = adminStep && !!(await getSetting('admin_pw'));
  const form = adminStep ? `
      <form method="post" action="/login">
        <h2>${icon('lock')}Compte administrateur</h2>
        <p class="muted">${hasPw ? 'Ce compte est protégé. Entrez le mot de passe administrateur.' : 'Première connexion : choisissez le mot de passe qui protégera ce compte (8 caractères min.).'}</p>
        ${err}
        ${csrf(req)}<input type="hidden" name="next" value="${next}"><input type="hidden" name="admin" value="1">
        <label>Mot de passe<span class="field">${icon('lock')}<input name="password" type="password" required ${hasPw ? '' : 'minlength="8"'} autocomplete="${hasPw ? 'current-password' : 'new-password'}" autofocus></span></label>
        ${hasPw ? '' : `<label>Confirmer le mot de passe<span class="field">${icon('lock')}<input name="password2" type="password" required minlength="8" autocomplete="new-password"></span></label>`}
        <button class="btn primary full">${hasPw ? 'Entrer' : 'Créer le mot de passe et entrer'}</button>
        <p class="switch"><a href="/login">← Ce n'est pas moi</a></p>
      </form>` : `
      <form method="post" action="/login">
        <h2>Bienvenue</h2><p class="muted">Entrez votre nom d'utilisateur pour accéder au site.</p>
        ${err}
        ${csrf(req)}<input type="hidden" name="next" value="${next}">
        <label>Nom d'utilisateur<span class="field">${icon('user')}<input name="username" required minlength="2" maxlength="30" autocomplete="username" autofocus placeholder="Votre nom"></span></label>
        <button class="btn primary full">Entrer</button>
        <p class="switch">Première visite ? Votre compte est créé automatiquement avec ce nom.</p>
      </form>`;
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
    <div class="auth-panel card">${form}
    </div>
  </div>`, { bare: true }));
}));

const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

// Nom d'utilisateur seul : s'il existe on se connecte, sinon le compte est créé
app.post('/login', checkCsrf, ah(async (req, res) => {
  const name = req.body.admin === '1' ? ADMIN_NAME : cleanName(req.body.username);
  const next = safeNext(req.body.next);
  if (!NAME_RE.test(name))
    return res.redirect('/login?next=' + encodeURIComponent(next) + '&err=' + encodeURIComponent("Nom invalide : 2 à 30 caractères (lettres, chiffres, espace, . _ -)"));
  const key = userKey(name);
  const isAdmin = key === ADMIN_KEY;
  // Le compte administrateur (seul à pouvoir ajouter) exige un mot de passe
  if (isAdmin) {
    const back = (m) => res.redirect('/login?admin=1&next=' + encodeURIComponent(next) + (m ? '&err=' + encodeURIComponent(m) : ''));
    const pw = String(req.body.password || '');
    if (!pw) return back();
    const stored = await getSetting('admin_pw');
    if (stored) {
      if (!checkPw(pw, stored)) { await new Promise((r) => setTimeout(r, 800)); return back('Mot de passe incorrect'); }
    } else {
      if (pw.length < 8) return back('Le mot de passe doit contenir au moins 8 caractères');
      if (pw !== String(req.body.password2 || '')) return back('Les deux mots de passe ne correspondent pas');
      await q('INSERT INTO settings (k, v) VALUES ($1, $2) ON CONFLICT (k) DO NOTHING', ['admin_pw', hashPw(pw)]);
      if (!checkPw(pw, await getSetting('admin_pw'))) return back('Mot de passe déjà défini : entrez-le');
    }
  }
  let u = await one('SELECT id FROM users WHERE ukey = $1', [key]);
  if (!u) {
    const maxId = (await one('SELECT COALESCE(MAX(id), 0)::int AS m FROM resources')).m;
    await q('INSERT INTO users (ukey, fullname, is_admin, notif_seen_id) VALUES ($1, $2, $3, $4) ON CONFLICT (ukey) DO NOTHING', [key, isAdmin ? ADMIN_NAME : name, isAdmin, maxId]);
    u = await one('SELECT id FROM users WHERE ukey = $1', [key]);
  }
  await q('UPDATE users SET last_seen = now() WHERE id = $1', [u.id]);
  req.session.uid = u.id;
  res.redirect(next);
}));

app.get('/logout', ah(async (req, res) => {
  // Déconnexion : n'apparaît plus « en ligne »
  if (res.locals.user) await q("UPDATE users SET last_seen = now() - interval '10 minutes' WHERE id = $1", [res.locals.user.id]);
  req.session = null;
  res.redirect('/login');
}));

app.use(requireLogin);

// ---------- Accueil ----------
app.get('/', ah(async (req, res) => {
  const mods = await q(`SELECT m.*, COUNT(r.id)::int AS n FROM modules m LEFT JOIN resources r ON r.module_id = m.id
    GROUP BY m.id ORDER BY m.semester, m.code`);
  const me = res.locals.user;
  const disabled = await disabledSems();
  const hidden = me.is_admin ? [] : disabled;
  const statMap = Object.fromEntries((await q(`SELECT r.type, COUNT(*)::int AS n FROM resources r JOIN modules m ON m.id = r.module_id
    WHERE m.semester <> ALL($1::text[]) GROUP BY r.type`, [hidden])).map((s) => [s.type, s.n]));
  const recent = await q(`SELECT r.*, u.fullname, m.code FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id WHERE m.semester <> ALL($1::text[]) ORDER BY r.id DESC LIMIT 8`, [hidden]);
  const { n: nUsers, online: nOnline } = await one(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE ${ONLINE_SQL})::int AS online FROM users`);
  const bySem = {};
  for (const sem of disabled) bySem[sem] = [];
  for (const m of mods) (bySem[m.semester] ||= []).push(m);
  const sems = Object.keys(bySem).sort(semSort);
  // Carte de module : grisée et non cliquable pour les membres si le semestre est désactivé
  const modCard = (m, off) => (off && !me.is_admin)
    ? `<div class="mod disabled" style="--c:${modColor(m.code)}" aria-disabled="true">
    <span class="mod-top"><span class="code">${esc(m.code)}</span>${icon('lock')}</span>
    <b>${esc(m.name)}</b><small>Bientôt disponible</small></div>`
    : `<a class="mod${off ? ' soon' : ''}" href="/m/${m.id}" style="--c:${modColor(m.code)}">
    <span class="mod-top"><span class="code">${esc(m.code)}</span>${m.credits ? `<span class="cr">${m.credits} crédits</span>` : ''}</span>
    <b>${esc(m.name)}</b>
    <small>${icon('layers')}${m.n} ressource${m.n > 1 ? 's' : ''}</small></a>`;

  await render(res, 'Accueil', `
  <section class="hero">
    <div><h1>Bonjour, ${esc(res.locals.user.fullname.split(' ')[0])}</h1>
    <p>Résumés, TP corrigés, examens précédents — tout pour réviser avec la Méthode Polytechnique.</p></div>
    <div class="hero-meta">${(() => { const inner = `${icon('user')}${nUsers} membre${nUsers > 1 ? 's' : ''}<i class="dot"></i>${nOnline} en ligne`;
      return res.locals.user.is_admin ? `<a href="/membres" title="Voir les membres">${inner}</a>` : `<span class="count">${inner}</span>`; })()}<span>${icon('layers')}${mods.length} modules</span></div>
  </section>
  <div class="stats">${Object.entries(TYPES).map(([k, t]) => `<div>${icon(t.icon)}<b>${statMap[k] || 0}</b><small>${t.label}</small></div>`).join('')}</div>
  ${sems.map((sem) => { const off = disabled.includes(sem), list = bySem[sem]; return `
  <h2 class="section${off ? ' off' : ''}">${icon(off ? 'lock' : 'folder')}${esc(sem)}${off ? '<span class="soon-tag">Bientôt disponible</span>' : ''}
    ${me.is_admin && (off || sem === 'Semestre 8') ? `<form method="post" action="/semesters/toggle" class="semtoggle">${csrf(req)}<input type="hidden" name="sem" value="${esc(sem)}"><button class="btn">${off ? 'Activer pour les membres' : 'Désactiver'}</button></form>` : ''}</h2>
  <div class="grid${off ? ' off' : ''}">${list.map((m) => modCard(m, off)).join('')}
    ${!list.length && off && !me.is_admin ? `<div class="mod disabled placeholder">${icon('lock', 'lg')}<b>Bientôt disponible</b><small>Les modules du ${esc(sem)} arrivent prochainement</small></div>` : ''}
    ${canAdd(me) ? `<a class="mod add" href="/modules/new?semester=${encodeURIComponent(sem)}">${icon('plus', 'lg')}<b>Ajouter un module</b><small>${esc(sem)}</small></a>` : ''}
  </div>`; }).join('')}
  <h2 class="section">${icon('clock')}Derniers ajouts</h2>
  <div class="list">${recent.length ? recent.map(resourceRow).join('') : `<p class="empty">${icon('folder', 'lg')}Aucune ressource pour le moment.${canAdd(res.locals.user) ? '<br><a href="/add">Ajouter la première ressource</a>' : ''}</p>`}</div>
  `);
}));

// ---------- Modules ----------
app.get('/modules/new', requireAdder, ah(async (req, res) => {
  await render(res, 'Nouveau module', `
  <a class="back" href="/">${icon('back')}Tous les modules</a>
  <form method="post" action="/modules" class="card narrow">
    <h2>${icon('folder')}Ajouter un module</h2>${csrf(req)}
    <label>Code<input name="code" required maxlength="15" placeholder="INF4061"></label>
    <label>Nom de la matière<input name="name" required maxlength="100"></label>
    <div class="row2"><label>Semestre<input name="semester" required value="${esc(String(req.query.semester || 'Semestre 7').slice(0, 30))}" maxlength="30"></label>
    <label>Crédits<input name="credits" type="number" min="0" max="30"></label></div>
    <button class="btn primary">${icon('plus')}Créer le module</button>
  </form>`);
}));

app.post('/modules', requireAdder, checkCsrf, ah(async (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase().slice(0, 15);
  const name = String(req.body.name || '').trim().slice(0, 100);
  const semester = String(req.body.semester || '').trim().slice(0, 30) || 'Semestre 7';
  const credits = req.body.credits ? parseInt(req.body.credits, 10) : null;
  if (!code || !name) return res.redirect('/modules/new');
  const existing = await one('SELECT id FROM modules WHERE code = $1', [code]);
  if (existing) return res.redirect('/m/' + existing.id);
  const r = await one('INSERT INTO modules (code, name, semester, credits, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [code, name, semester, Number.isFinite(credits) ? credits : null, res.locals.user.id]);
  res.redirect('/m/' + r.id);
}));

const intId = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

app.get('/m/:id', ah(async (req, res) => {
  const id = intId(req.params.id);
  const m = id && await one('SELECT m.*, u.fullname AS creator FROM modules m LEFT JOIN users u ON u.id = m.created_by WHERE m.id = $1', [id]);
  if (!m) return res.status(404), render(res, 'Introuvable', '<div class="card"><h2>Module introuvable</h2></div>');
  if ((await hiddenSems(res.locals.user)).includes(m.semester)) return soonPage(res, m.semester);
  const type = TYPES[req.query.type] ? req.query.type : null;
  const rows = await q(`SELECT r.*, u.fullname FROM resources r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.module_id = $1 ${type ? 'AND r.type = $2' : ''} ORDER BY r.id DESC`, type ? [m.id, type] : [m.id]);
  const counts = Object.fromEntries((await q('SELECT type, COUNT(*)::int AS n FROM resources WHERE module_id = $1 GROUP BY type', [m.id])).map((c) => [c.type, c.n]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  await render(res, m.name, `
  <a class="back" href="/">${icon('back')}Tous les modules</a>
  <div class="mod-head" style="--c:${modColor(m.code)}"><div><span class="code">${esc(m.code)}</span><h1>${esc(m.name)}</h1>
    <p>${esc(m.semester)}${m.credits ? ' · ' + m.credits + ' crédits' : ''}${m.creator ? ` · ajouté par <b>${esc(shown(m.creator))}</b>` : ''}</p></div>
    ${canAdd(res.locals.user) ? `<a class="btn primary" href="/add?module=${m.id}${type ? '&type=' + type : ''}">${icon('plus')}Ajouter à ce module</a>` : ''}</div>
  <div class="tabs"><a href="/m/${m.id}" class="${!type ? 'on' : ''}">${icon('layers')}Tout <i>${total}</i></a>
    ${Object.entries(TYPES).map(([k, t]) => `<a href="/m/${m.id}?type=${k}" class="${type === k ? 'on' : ''}">${icon(t.icon)}${t.label} <i>${counts[k] || 0}</i></a>`).join('')}</div>
  <div class="list">${rows.length ? rows.map(resourceRow).join('') : `<p class="empty">${icon('folder', 'lg')}Rien ici pour l'instant.${canAdd(res.locals.user) ? `<br><a href="/add?module=${m.id}${type ? '&type=' + type : ''}">Ajoutez la première ressource</a>` : ''}</p>`}</div>
  `);
}));

// ---------- Ressources ----------
// Formulaire commun à l'ajout et à la modification (r = ressource existante, ou null pour un ajout)
function resourceForm(req, res, { r, mods, err, selMod, selType }) {
  const edit = !!r;
  const val = (k) => esc(r?.[k] ?? '');
  const action = edit ? `/r/${r.id}/edit` : '/add';
  return `
  <a class="back" href="${edit ? `/r/${r.id}` : '/'}">${icon('back')}${edit ? 'Retour à la ressource' : 'Retour'}</a>
  <form method="post" action="${action}" enctype="multipart/form-data" class="card narrow" id="addform" data-direct="${storage.direct ? 1 : 0}">
    <input type="hidden" name="file_key" value=""><input type="hidden" name="file_name" value="">
    <h2>${icon(edit ? 'pencil' : 'plus')}${edit ? 'Modifier la ressource' : 'Ajouter une ressource'}</h2>
    <p class="muted">${edit ? 'Les changements sont visibles immédiatement par tous les membres.' : `Elle sera visible par tous les membres, avec votre nom : <b>${esc(res.locals.user.fullname)}</b>.`}</p>${err ? `<p class="error">${esc(err)}</p>` : ''}
    ${csrf(req)}
    <label>Catégorie</label>
    <div class="typepick">${Object.entries(TYPES).map(([k, t]) => `<label><input type="radio" name="type" value="${k}" ${k === selType ? 'checked' : ''}><span>${icon(t.icon)}${t.label}</span></label>`).join('')}</div>
    <label>Module<select name="module_id" required>${mods.map((m) => `<option value="${m.id}" ${String(m.id) === String(selMod) ? 'selected' : ''}>${esc(m.code)} — ${esc(m.name)}</option>`).join('')}</select></label>
    <label>Titre<input name="title" required maxlength="150" value="${val('title')}" placeholder="Ex : Solution TP3 — MongoDB agrégations"></label>
    <label>Année / session <small>(optionnel)</small><input name="year" maxlength="30" value="${val('year')}" placeholder="2025-2026, Rattrapage 2024…"></label>
    <label>Contenu / notes <small>(optionnel — résumé, consignes, correction…)</small><textarea name="content" rows="9" maxlength="100000">${val('content')}</textarea></label>
    ${edit && r.file_name ? `<div class="curfile">${icon('clip')}<span>Fichier actuel : <b>${esc(r.file_name)}</b> <small>${fmtSize(r.file_size)}</small></span>
      <label class="check"><input type="checkbox" name="remove_file" value="1"> Supprimer ce fichier</label></div>` : ''}
    <label>${edit && r.file_name ? 'Remplacer le fichier' : 'Fichier'} <small>(optionnel — PDF, Word, PPT, ZIP, image, code… 50 Mo max)</small><input type="file" name="file"></label>
    <p class="upstatus" id="upstatus" hidden></p>
    <div class="formactions">
      <button class="btn primary" type="submit">${icon(edit ? 'checks' : 'plus')}${edit ? 'Enregistrer les modifications' : 'Publier'}</button>
      ${edit ? `<a class="btn" href="/r/${r.id}">Annuler</a>` : ''}
    </div>
  </form>
  <script>
  (function () {
    var form = document.getElementById('addform');
    if (form.getAttribute('data-direct') !== '1') return;
    var input = form.querySelector('input[type=file]'), btn = form.querySelector('button[type=submit]'), st = document.getElementById('upstatus');
    var MAX = ${MAX_FILE}, OK = ${ALLOWED_EXT};
    function say(t) { st.hidden = !t; st.textContent = t || ''; }
    form.addEventListener('submit', function (e) {
      var f = input.files[0];
      if (!f) return; // pas de fichier : envoi normal du formulaire
      e.preventDefault();
      if (!OK.test(f.name)) return alert('Format de fichier non accepté (PDF, Office, ZIP, images, code…).');
      if (f.size > MAX) return alert('Fichier trop volumineux (50 Mo max).');
      btn.disabled = true; say('Préparation de l\\'envoi…');
      fetch('/upload-url', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ _csrf: form._csrf.value, name: f.name, size: String(f.size) }) })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || 'erreur ' + r.status); return d; }); })
        .then(function (d) {
          return new Promise(function (resolve, reject) {
            var x = new XMLHttpRequest();
            x.open('PUT', d.url);
            x.setRequestHeader('Content-Type', d.type);
            x.setRequestHeader('x-upsert', 'false');
            x.upload.onprogress = function (ev) { if (ev.lengthComputable) say('Envoi du fichier… ' + Math.round(ev.loaded * 100 / ev.total) + ' %'); };
            x.onload = function () { x.status < 300 ? resolve(d) : reject(new Error('stockage ' + x.status)); };
            x.onerror = function () { reject(new Error('connexion interrompue')); };
            x.send(f);
          });
        })
        .then(function (d) {
          say('Enregistrement…');
          form.file_key.value = d.key; form.file_name.value = f.name;
          input.disabled = true; // le fichier est déjà stocké, on n'envoie que les informations
          form.submit();
        })
        .catch(function (err) { btn.disabled = false; say(''); alert("Le fichier n'a pas pu être envoyé : " + err.message); });
    });
  })();
  </script>`;
}

// Lecture des champs + du fichier envoyé (direct vers Supabase, ou via le serveur en local)
// Renvoie { error } ou { mod, type, title, year, content, file } (file = { name, key, size } ou null)
async function readResourceForm(req) {
  const b = req.body;
  const modId = intId(b.module_id);
  const mod = modId && await one('SELECT id FROM modules WHERE id = $1', [modId]);
  const out = {
    mod, type: b.type,
    title: String(b.title || '').trim().slice(0, 150),
    year: String(b.year || '').trim().slice(0, 30) || null,
    content: String(b.content || '').trim().slice(0, 100000) || null,
    file: null,
  };
  if (b.file_key) {
    const key = String(b.file_key);
    const name = String(b.file_name || '').slice(0, 200);
    const st = storage.direct && key === req.session.upKey ? await storage.stat(key) : null;
    req.session.upKey = null;
    if (!st || !name || !ALLOWED_EXT.test(name)) { if (st) await storage.del(key); return { error: 'Le fichier envoyé est introuvable. Réessayez.' }; }
    if (st.size > MAX_FILE) { await storage.del(key); return { error: 'Fichier trop volumineux (50 Mo max)' }; }
    out.file = { key, name, size: st.size };
  } else if (req.file) {
    if (storage.direct) return { error: 'Activez JavaScript pour envoyer un fichier.' };
    const key = crypto.randomBytes(16).toString('hex') + path.extname(req.file.originalname).toLowerCase();
    try { await storage.put(key, req.file.buffer, mimeOf(req.file.originalname)); }
    catch (e) { console.error(e); return { error: "Le fichier n'a pas pu être enregistré. Réessayez." }; }
    out.file = { key, name: req.file.originalname, size: req.file.size };
  }
  if (!mod || !TYPES[out.type] || !out.title) {
    if (out.file) await storage.del(out.file.key);
    return { error: 'Choisissez une catégorie, un module et un titre.' };
  }
  return out;
}

const parseUpload = (errUrl) => (req, res, next) => upload.single('file')(req, res, (err) => {
  if (err) return res.redirect(errUrl(req) + encodeURIComponent(err.code === 'LIMIT_FILE_SIZE' ? 'Fichier trop volumineux (50 Mo max)' : 'Erreur de téléversement'));
  next();
});

app.get('/add', requireAdder, ah(async (req, res) => {
  const mods = await q('SELECT * FROM modules ORDER BY semester, code');
  await render(res, 'Ajouter', resourceForm(req, res, {
    r: null, mods, err: req.query.err, selMod: req.query.module || '', selType: TYPES[req.query.type] ? req.query.type : 'resume',
  }));
}));

app.post('/add', requireAdder, parseUpload(() => '/add?err='), checkCsrf, ah(async (req, res) => {
  const f = await readResourceForm(req);
  if (f.error) return res.redirect('/add?err=' + encodeURIComponent(f.error));
  if (!f.content && !f.file) return res.redirect('/add?err=' + encodeURIComponent('Ajoutez au moins un contenu texte ou un fichier (PDF, Office, ZIP, images, code).'));
  const r = await one(`INSERT INTO resources (module_id, type, title, year, content, file_name, file_path, file_size, user_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [f.mod.id, f.type, f.title, f.year, f.content,
    f.file?.name || null, f.file?.key || null, f.file?.size || null, res.locals.user.id]);
  res.redirect('/r/' + r.id);
}));

// Modification (administrateur) : catégorie, module, titre, année, contenu, fichier
app.get('/r/:id/edit', requireAdder, ah(async (req, res) => {
  const id = intId(req.params.id);
  const r = id && await one('SELECT * FROM resources WHERE id = $1', [id]);
  if (!r) return res.status(404), render(res, 'Introuvable', '<div class="card"><h2>Ressource introuvable</h2></div>');
  const mods = await q('SELECT * FROM modules ORDER BY semester, code');
  await render(res, 'Modifier', resourceForm(req, res, { r, mods, err: req.query.err, selMod: r.module_id, selType: r.type }));
}));

app.post('/r/:id/edit', requireAdder, parseUpload((req) => `/r/${intId(req.params.id)}/edit?err=`), checkCsrf, ah(async (req, res) => {
  const id = intId(req.params.id);
  const old = id && await one('SELECT * FROM resources WHERE id = $1', [id]);
  if (!old) return res.status(404), render(res, 'Introuvable', '<div class="card"><h2>Ressource introuvable</h2></div>');
  const back = (m) => res.redirect(`/r/${id}/edit?err=` + encodeURIComponent(m));
  const f = await readResourceForm(req);
  if (f.error) return back(f.error);
  // Fichier : nouveau > supprimé > inchangé
  const removing = req.body.remove_file === '1';
  const file = f.file || (removing ? null : old.file_path ? { name: old.file_name, key: old.file_path, size: old.file_size } : null);
  if (!f.content && !file) { if (f.file) await storage.del(f.file.key); return back('Gardez au moins un contenu texte ou un fichier.'); }
  await q(`UPDATE resources SET module_id = $1, type = $2, title = $3, year = $4, content = $5,
    file_name = $6, file_path = $7, file_size = $8, updated_at = now() WHERE id = $9`,
    [f.mod.id, f.type, f.title, f.year, f.content, file?.name || null, file?.key || null, file?.size || null, id]);
  if (old.file_path && old.file_path !== file?.key) await storage.del(old.file_path);
  res.redirect('/r/' + id);
}));

// Donne au navigateur une URL signée pour envoyer le fichier directement à Supabase
app.post('/upload-url', requireAdder, checkCsrf, ah(async (req, res) => {
  if (!storage.direct) return res.status(400).json({ error: 'Envoi direct non disponible' });
  const name = String(req.body.name || '');
  const size = Number(req.body.size);
  if (!ALLOWED_EXT.test(name)) return res.status(400).json({ error: 'Format de fichier non accepté' });
  if (!(size > 0) || size > MAX_FILE) return res.status(400).json({ error: 'Fichier trop volumineux (50 Mo max)' });
  const key = crypto.randomBytes(16).toString('hex') + path.extname(name).toLowerCase();
  const url = await storage.signUpload(key);
  req.session.upKey = key;
  res.json({ url, key, type: mimeOf(name) });
}));

app.get('/r/:id', ah(async (req, res) => {
  const id = intId(req.params.id);
  const r = id && await one(`SELECT r.*, u.fullname, m.code, m.name AS module_name, m.semester FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id WHERE r.id = $1`, [id]);
  if (!r) return res.status(404), render(res, 'Introuvable', '<div class="card"><h2>Ressource introuvable</h2></div>');
  if ((await hiddenSems(res.locals.user)).includes(r.semester)) return soonPage(res, r.semester);
  const t = typeOf(r.type);
  const u = res.locals.user;
  const canDelete = u.is_admin || u.id === r.user_id;
  const isImg = r.file_name && /\.(png|jpe?g|gif|webp)$/i.test(r.file_name);
  const isPdf = r.file_name && /\.pdf$/i.test(r.file_name);
  await render(res, r.title, `
  <a class="back" href="/m/${r.module_id}">${icon('back')}${esc(r.code)} · ${esc(r.module_name)}</a>
  <article class="card">
    <div class="res-head"><span class="tag big">${icon(t.icon)}${t.label}</span>${r.year ? `<span class="tag light">${icon('calendar')}${esc(r.year)}</span>` : ''}</div>
    <h1>${esc(r.title)}</h1>
    <div class="author">${avatar(shown(r.fullname))}<span><small>Ajouté par</small><b>${esc(shown(r.fullname) || 'Utilisateur supprimé')}</b><small>${fmtDate(r.created_at)}${r.updated_at ? ` · modifié le ${fmtDate(r.updated_at)}` : ''}</small></span></div>
    ${r.content ? `<div class="content">${esc(r.content)}</div>` : ''}
    ${r.file_name ? `<div class="file"><span class="fname">${icon('clip')}<span>${esc(r.file_name)}<small>${fmtSize(r.file_size)}</small></span></span>
      <span>${isPdf || isImg ? `<a class="btn ghost" href="/files/${r.id}?inline=1" target="_blank">${icon('eye')}Ouvrir</a>` : ''}<a class="btn primary" href="/files/${r.id}">${icon('download')}Télécharger</a></span></div>
      ${isImg ? `<img class="preview" src="/files/${r.id}?inline=1" alt="">` : ''}
      ${isPdf ? `<iframe class="preview" src="/files/${r.id}?inline=1"></iframe>` : ''}` : ''}
    ${canAdd(u) || canDelete ? `<div class="resactions">${canAdd(u) ? `<a class="btn" href="/r/${r.id}/edit">${icon('pencil')}Modifier</a>` : ''}${canDelete ? `<form method="post" action="/r/${r.id}/delete" onsubmit="return confirm('Supprimer définitivement cette ressource ?')">${csrf(req)}<button class="btn danger">${icon('trash')}Supprimer</button></form>` : ''}</div>` : ''}
  </article>`);
}));

app.post('/r/:id/delete', checkCsrf, ah(async (req, res) => {
  const id = intId(req.params.id);
  const r = id && await one('SELECT * FROM resources WHERE id = $1', [id]);
  const u = res.locals.user;
  if (!r || !(u.is_admin || u.id === r.user_id)) return res.status(403), render(res, 'Interdit', '<div class="card"><h2>Action non autorisée</h2></div>');
  await q('DELETE FROM resources WHERE id = $1', [r.id]);
  if (r.file_path) await storage.del(r.file_path);
  res.redirect('/m/' + r.module_id);
}));

app.get('/files/:id', ah(async (req, res) => {
  const id = intId(req.params.id);
  const r = id && await one('SELECT r.file_name, r.file_path, m.semester FROM resources r JOIN modules m ON m.id = r.module_id WHERE r.id = $1', [id]);
  if (!r || !r.file_path || (await hiddenSems(res.locals.user)).includes(r.semester)) return res.sendStatus(404);
  const inline = req.query.inline && /\.(pdf|png|jpe?g|gif|webp)$/i.test(r.file_name);
  if (storage.direct) {
    const url = await storage.signedUrl(r.file_path, inline ? null : r.file_name);
    return url ? res.redirect(302, url) : res.sendStatus(404);
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', inline ? mimeOf(r.file_name) : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(r.file_name)}`);
  await storage.send(res, r.file_path);
}));

// ---------- Notifications ----------
app.get('/notifications/count', ah(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ unread: await unreadCount(res.locals.user) });
}));

app.post('/notifications/read', checkCsrf, ah(async (req, res) => {
  await markAllRead(res.locals.user);
  if (req.get('X-Requested-With') === 'fetch') return res.json({ ok: true });
  let back = '/';
  try { back = new URL(req.get('Referer')).pathname; } catch {}
  res.redirect(safeNext(back));
}));

app.get('/notifications', ah(async (req, res) => {
  const u = res.locals.user;
  const seen = u.notif_seen_id;
  const items = await notifList(u, 100);
  const nNew = items.filter((i) => i.id > seen).length;
  await markAllRead(u);
  res.locals.notif = { count: 0, items: items.slice(0, 8) };
  res.locals.user = { ...u, notif_seen_id: Number.MAX_SAFE_INTEGER };
  await render(res, 'Notifications', `
  <a class="back" href="/">${icon('back')}Accueil</a>
  <div class="card narrow notif-page">
    <h2>${icon('bell')}Notifications</h2>
    <p class="muted">${nNew ? `${nNew} nouvelle${nNew > 1 ? 's' : ''} depuis votre dernière visite` : 'Vous êtes à jour'}</p>
    <div class="bell-list">${items.length ? items.map((i) => notifItem(i, seen)).join('') : `<p class="bell-empty">${icon('bell', 'lg')}Aucune notification pour l'instant</p>`}</div>
  </div>`);
}));

// ---------- Semestres : page « bientôt » et activation ----------
const soonPage = (res, sem) => (res.status(403), render(res, 'Bientôt disponible',
  `<a class="back" href="/">${icon('back')}Accueil</a><div class="card narrow"><h2>${icon('lock')}${esc(sem)}</h2>
  <p class="muted">Ce semestre n'est pas encore ouvert. Son contenu sera disponible bientôt.</p><a class="btn primary" href="/">Retour à l'accueil</a></div>`));

app.post('/semesters/toggle', requireAdmin, checkCsrf, ah(async (req, res) => {
  const sem = String(req.body.sem || '').trim().slice(0, 30);
  if (!sem) return res.redirect('/');
  const list = await disabledSems();
  const next = list.includes(sem) ? list.filter((x) => x !== sem) : [...list, sem];
  await q('INSERT INTO settings (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v', ['disabled_semesters', JSON.stringify(next)]);
  res.redirect('/');
}));

// ---------- Membres ----------
// « En ligne » = actif dans les 5 dernières minutes (une page ouverte rafraîchit l'activité toutes les 30 s)
const ONLINE_SQL = "(last_seen IS NOT NULL AND last_seen > now() - interval '5 minutes')";

app.get('/membres', requireAdmin, ah(async (req, res) => {
  const users = await q(`SELECT u.id, u.fullname, u.is_admin, u.last_seen, u.created_at, ${ONLINE_SQL.replace(/last_seen/g, 'u.last_seen')} AS online,
      (SELECT COUNT(*)::int FROM resources r WHERE r.user_id = u.id) AS n
    FROM users u ORDER BY online DESC, u.last_seen DESC NULLS LAST, u.id`);
  const online = users.filter((u) => u.online);
  const row = (u) => `<div class="member ${u.online ? 'on' : ''}">
    <span class="mav">${avatar(u.fullname)}<i class="dot" title="${u.online ? 'En ligne' : 'Hors ligne'}"></i></span>
    <span class="minfo"><b>${esc(u.fullname)}${u.id === res.locals.user.id ? ' <small class="you">(vous)</small>' : ''}</b>
      <small>${u.is_admin ? `<span class="tag">${icon('lock')}Administrateur</span>` : 'Membre'}${u.n ? ` · ${u.n} ajout${u.n > 1 ? 's' : ''}` : ''}</small></span>
    <span class="mstatus">${u.online ? '<b class="live">En ligne</b>' : u.last_seen ? `Vu ${timeAgo(u.last_seen)}` : 'Jamais connecté'}</span>
    ${u.is_admin ? '' : `<form method="post" action="/membres/${u.id}/delete" class="mdel" onsubmit="return confirm('Supprimer le compte « ${esc(u.fullname).replace(/'/g, '&#39;')} » ? Ses ajouts seront attribués à ${esc(ADMIN_NAME)}.')">${csrf(req)}<button class="iconbtn danger" title="Supprimer ce compte">${icon('trash')}</button></form>`}
  </div>`;
  await render(res, 'Membres', `
  <a class="back" href="/">${icon('back')}Accueil</a>
  <div class="card narrow members">
    <h2>${icon('user')}Membres</h2>
    <p class="muted"><b class="live">${online.length} en ligne</b> · ${users.length} membre${users.length > 1 ? 's' : ''} au total</p>
    ${online.length ? `<h3 class="mgroup">En ligne maintenant</h3>${online.map(row).join('')}` : ''}
    ${users.length > online.length ? `<h3 class="mgroup">Hors ligne</h3>${users.filter((u) => !u.online).map(row).join('')}` : ''}
  </div>`);
}));

// Suppression d'un compte par l'admin : ses ressources et modules passent à l'administrateur
app.post('/membres/:id/delete', requireAdmin, checkCsrf, ah(async (req, res) => {
  const id = intId(req.params.id);
  const target = id && await one('SELECT id, is_admin FROM users WHERE id = $1', [id]);
  if (!target || target.is_admin) return res.redirect('/membres');
  const admin = res.locals.user.id;
  await q('UPDATE resources SET user_id = $1 WHERE user_id = $2', [admin, id]);
  await q('UPDATE modules SET created_by = $1 WHERE created_by = $2', [admin, id]);
  await q('DELETE FROM users WHERE id = $1', [id]);
  res.redirect('/membres');
}));

// ---------- Recherche ----------
app.get('/search', ah(async (req, res) => {
  const qs = String(req.query.q || '').trim().slice(0, 100);
  const like = '%' + qs.replace(/[\\%_]/g, '') + '%';
  const rows = qs ? await q(`SELECT r.*, u.fullname, m.code FROM resources r LEFT JOIN users u ON u.id = r.user_id
    JOIN modules m ON m.id = r.module_id
    WHERE (r.title ILIKE $1 OR r.content ILIKE $1 OR m.name ILIKE $1 OR m.code ILIKE $1 OR r.year ILIKE $1)
      AND m.semester <> ALL($2::text[])
    ORDER BY r.id DESC LIMIT 100`, [like, await hiddenSems(res.locals.user)]) : [];
  await render(res, 'Recherche', `
  <h2 class="section">${icon('search')}Résultats pour « ${esc(qs)} » <small>${rows.length}</small></h2>
  <div class="list">${rows.length ? rows.map(resourceRow).join('') : `<p class="empty">${icon('search', 'lg')}Aucun résultat.</p>`}</div>`, { q: qs });
}));

// ---------- Erreurs ----------
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return res.end();
  res.status(500).send('<!doctype html><meta charset="utf-8"><title>Erreur</title><p style="font-family:sans-serif;padding:40px">Une erreur est survenue. Réessayez dans un instant.</p>');
});

// ---------- Démarrage ----------
// Sur Vercel, api/index.js importe l'app ; en local ou sur un serveur classique, on écoute un port.
module.exports = app;
if (require.main === module) {
  init()
    .then(() => app.listen(PORT, () => console.log(`Méthode Polytechnique en ligne : http://localhost:${PORT}`)))
    .catch((e) => { console.error('Démarrage impossible :', e.message); process.exit(1); });
}
