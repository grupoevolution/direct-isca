const express = require('express');
const session = require('express-session');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs');
const initSql = require('sql.js');

const app  = express();
const PORT = process.env.PORT || 3000;
const PIN  = process.env.ADMIN_PIN || '8203';
const DB_PATH = path.join(__dirname, 'db', 'data.json');

let db;
async function initDB() {
  const SQL = await initSql();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }
  db.run(`CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    prompt TEXT NOT NULL,
    vsl_url TEXT NOT NULL DEFAULT '',
    subtitle TEXT NOT NULL DEFAULT '',
    images TEXT NOT NULL DEFAULT '[]',
    template TEXT NOT NULL DEFAULT 'dark',
    clicks INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nome TEXT NOT NULL,
    telefone TEXT NOT NULL,
    page_slug TEXT NOT NULL,
    page_title TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  try { db.run(`ALTER TABLE pages ADD COLUMN subtitle TEXT NOT NULL DEFAULT ''`); } catch(e){}
  try { db.run(`ALTER TABLE pages ADD COLUMN clicks INTEGER NOT NULL DEFAULT 0`); } catch(e){}
  saveDB();
}

function saveDB() {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}
function qAll(sql, p=[]) {
  const r = db.exec(sql, p);
  if (!r.length) return [];
  return r[0].values.map(row => Object.fromEntries(r[0].columns.map((c,i)=>[c,row[i]])));
}
function qOne(sql, p=[]) { return qAll(sql,p)[0]||null; }

const upload = multer({
  storage: multer.diskStorage({
    destination: (req,file,cb) => cb(null, path.join(__dirname,'uploads')),
    filename: (req,file,cb) => cb(null, Date.now()+'-'+file.originalname.replace(/\s/g,'_'))
  }),
  limits: { fileSize: 20*1024*1024 }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({ secret: 'directisca2025', resave: false, saveUninitialized: false }));
app.use('/uploads', express.static(path.join(__dirname,'uploads')));

function auth(req,res,next){ req.session.auth ? next() : res.redirect('/admin/login'); }

// ── AUTH ──
app.get('/admin/login', (req,res) => res.send(loginPage()));
app.post('/admin/login', (req,res) => {
  if (req.body.pin === PIN) { req.session.auth=true; return res.redirect('/admin'); }
  res.send(loginPage('PIN incorreto'));
});
app.get('/admin/logout', (req,res) => { req.session.destroy(); res.redirect('/admin/login'); });

// ── ADMIN DASHBOARD ──
app.get('/admin', auth, (req,res) => {
  const pages = qAll(`SELECT p.*, (SELECT COUNT(*) FROM leads l WHERE l.page_slug=p.slug) as leads FROM pages p ORDER BY p.created_at DESC`);
  res.send(dashPage(pages));
});

// ── PAGES CRUD ──
app.get('/admin/pages/new', auth, (req,res) => res.send(formPage(null)));
app.get('/admin/pages/:id/edit', auth, (req,res) => {
  const p = qOne('SELECT * FROM pages WHERE id=?',[req.params.id]);
  if (!p) return res.redirect('/admin');
  res.send(formPage(p));
});
app.post('/admin/pages', auth, upload.array('images',10), (req,res) => {
  const {title,prompt,vsl_url,template,subtitle} = req.body;
  const slugify = require('slugify');
  let slug = slugify(title,{lower:true,strict:true});
  if (qOne('SELECT id FROM pages WHERE slug=?',[slug])) slug+='-'+Date.now();
  const images = (req.files||[]).map(f=>'/uploads/'+f.filename);
  db.run('INSERT INTO pages (title,slug,prompt,vsl_url,subtitle,images,template) VALUES (?,?,?,?,?,?,?)',
    [title,slug,prompt,vsl_url||'',subtitle||'',JSON.stringify(images),template||'dark']);
  saveDB(); res.redirect('/admin');
});
app.post('/admin/pages/:id/update', auth, upload.array('images',10), (req,res) => {
  const {title,prompt,vsl_url,template,subtitle,keep_images} = req.body;
  const p = qOne('SELECT * FROM pages WHERE id=?',[req.params.id]);
  if (!p) return res.redirect('/admin');
  const kept = keep_images==='on' ? JSON.parse(p.images) : [];
  const imgs = [...kept, ...(req.files||[]).map(f=>'/uploads/'+f.filename)];
  db.run('UPDATE pages SET title=?,prompt=?,vsl_url=?,subtitle=?,images=?,template=? WHERE id=?',
    [title,prompt,vsl_url||'',subtitle||'',JSON.stringify(imgs),template||'dark',req.params.id]);
  saveDB(); res.redirect('/admin');
});
app.post('/admin/pages/:id/delete', auth, (req,res) => {
  db.run('DELETE FROM pages WHERE id=?',[req.params.id]); saveDB(); res.redirect('/admin');
});
app.post('/admin/pages/:id/duplicate', auth, (req,res) => {
  const p = qOne('SELECT * FROM pages WHERE id=?',[req.params.id]);
  if (!p) return res.redirect('/admin');
  const slugify = require('slugify');
  let slug = slugify(p.title+'-copia',{lower:true,strict:true});
  if (qOne('SELECT id FROM pages WHERE slug=?',[slug])) slug+='-'+Date.now();
  db.run('INSERT INTO pages (title,slug,prompt,vsl_url,subtitle,images,template) VALUES (?,?,?,?,?,?,?)',
    [p.title+' (cópia)',slug,p.prompt,p.vsl_url,p.subtitle,p.images,p.template]);
  saveDB(); res.redirect('/admin');
});

// ── LEADS ──
app.get('/admin/leads', auth, (req,res) => {
  const {filter,from,to,page_slug} = req.query;
  let where='WHERE 1=1'; const params=[];
  if (filter==='today')      where+=` AND date(created_at)=date('now','localtime')`;
  else if (filter==='week')  where+=` AND created_at>=datetime('now','-7 days')`;
  else if (filter==='month') where+=` AND created_at>=datetime('now','-30 days')`;
  else if (filter==='custom'&&from&&to){ where+=` AND date(created_at) BETWEEN ? AND ?`; params.push(from,to); }
  if (page_slug){ where+=` AND page_slug=?`; params.push(page_slug); }
  const leads = qAll(`SELECT * FROM leads ${where} ORDER BY created_at DESC`,params);
  const pages  = qAll('SELECT slug,title FROM pages ORDER BY title');
  res.send(leadsPage(leads,pages,req.query));
});
app.get('/admin/leads/export', auth, (req,res) => {
  const {filter,from,to,page_slug} = req.query;
  let where='WHERE 1=1'; const params=[];
  if (filter==='today')      where+=` AND date(created_at)=date('now','localtime')`;
  else if (filter==='week')  where+=` AND created_at>=datetime('now','-7 days')`;
  else if (filter==='month') where+=` AND created_at>=datetime('now','-30 days')`;
  else if (filter==='custom'&&from&&to){ where+=` AND date(created_at) BETWEEN ? AND ?`; params.push(from,to); }
  if (page_slug){ where+=` AND page_slug=?`; params.push(page_slug); }
  const leads = qAll(`SELECT nome,telefone,page_title,created_at FROM leads ${where} ORDER BY created_at DESC`,params);
  let csv='Nome,Telefone,Página,Data\n';
  leads.forEach(l=>{ csv+=`"${l.nome}","${l.telefone}","${l.page_title}","${l.created_at}"\n`; });
  res.setHeader('Content-Type','text/csv');
  res.setHeader('Content-Disposition','attachment; filename="leads.csv"');
  res.send(csv);
});

// ── API ──
app.post('/api/lead', (req,res) => {
  const {nome,telefone,slug} = req.body;
  if (!nome||!telefone||!slug) return res.status(400).json({error:'missing'});
  const p = qOne('SELECT title FROM pages WHERE slug=?',[slug]);
  db.run('INSERT INTO leads (nome,telefone,page_slug,page_title) VALUES (?,?,?,?)',
    [nome,telefone,slug,p?p.title:slug]);
  saveDB(); res.json({ok:true});
});
app.post('/api/click/:slug', (req,res) => {
  db.run('UPDATE pages SET clicks=clicks+1 WHERE slug=?',[req.params.slug]);
  saveDB(); res.json({ok:true});
});

// ── PUBLIC ──
app.get('/', (req,res) => res.redirect('/admin'));
app.get('/:slug', (req,res) => {
  if (req.params.slug==='admin') return res.redirect('/admin');
  const p = qOne('SELECT * FROM pages WHERE slug=?',[req.params.slug]);
  if (!p) return res.status(404).send('<h1 style="font-family:sans-serif;padding:40px;color:#666">Página não encontrada</h1>');
  res.send(publicPage(p));
});

initDB().then(() => app.listen(PORT, ()=>console.log(`✅ Direct Isca rodando em http://localhost:${PORT}`)));

// ═══════════════════════════════════════════════════════════════════════════
// HTML
// ═══════════════════════════════════════════════════════════════════════════

const HEAD = (title) => `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Syne:wght@700;800&display=swap" rel="stylesheet">
`;

const ADMIN_CSS = `<style>
*{margin:0;padding:0;box-sizing:border-box;-webkit-tap-highlight-color:transparent}
:root{
  --bg:#07070f;--s1:#0f0f1c;--s2:#161626;--s3:#1c1c30;
  --b1:rgba(255,255,255,0.07);--b2:rgba(255,255,255,0.13);
  --ac:#7c3aff;--ac2:#ff3aad;--ac3:#3affe0;
  --tx:#f0eeff;--mu:#6b6888;--mu2:#9d9ab8;
  --ok:#22d3a0;--warn:#f59e0b;--err:#f43f5e;
}
html,body{height:100%}
body{background:var(--bg);color:var(--tx);font-family:'Inter',sans-serif;-webkit-font-smoothing:antialiased}
body::before{content:'';position:fixed;inset:0;background:radial-gradient(ellipse 60% 40% at 10% 0,rgba(124,58,255,.1),transparent 55%),radial-gradient(ellipse 40% 30% at 90% 95%,rgba(255,58,173,.07),transparent 50%);pointer-events:none;z-index:0}
a{text-decoration:none;color:inherit}

/* NAV */
.nav{position:sticky;top:0;z-index:100;height:54px;background:rgba(7,7,15,.9);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border-bottom:1px solid var(--b1);display:flex;align-items:center;justify-content:space-between;padding:0 20px;gap:12px}
.nav-brand{display:flex;align-items:center;gap:8px;flex-shrink:0}
.nav-icon{font-size:20px}
.nav-name{font-family:'Syne',sans-serif;font-weight:800;font-size:17px;background:linear-gradient(135deg,#fff,#c4b5fd,#f9a8d4);-webkit-background-clip:text;-webkit-text-fill-color:transparent;letter-spacing:-0.3px}
.nav-links{display:flex;gap:2px}
.nav-a{padding:5px 12px;border-radius:8px;font-size:13px;font-weight:500;color:var(--mu2);transition:.15s}
.nav-a:hover{color:var(--tx);background:rgba(255,255,255,.05)}
.nav-a.on{color:#fff;background:rgba(124,58,255,.22)}
.nav-out{font-size:12px;color:var(--mu);padding:5px 10px;border-radius:8px;transition:.15s}
.nav-out:hover{color:var(--mu2)}

/* LAYOUT */
.wrap{position:relative;z-index:1;max-width:1080px;margin:0 auto;padding:24px 20px 80px}

/* BUTTONS */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 18px;border-radius:10px;font-family:'Inter',sans-serif;font-size:13px;font-weight:600;cursor:pointer;border:none;transition:.15s;text-decoration:none;white-space:nowrap;-webkit-appearance:none}
.btn:active{transform:scale(.97)}
.btn-sm{padding:6px 12px;font-size:12px;border-radius:8px}
.btn-p{background:linear-gradient(135deg,var(--ac),var(--ac2));color:#fff;box-shadow:0 2px 14px rgba(124,58,255,.3)}
.btn-p:hover{box-shadow:0 4px 22px rgba(124,58,255,.45);transform:translateY(-1px)}
.btn-g{background:rgba(255,255,255,.06);color:var(--mu2);border:1px solid var(--b1)}
.btn-g:hover{background:rgba(255,255,255,.1);color:var(--tx)}
.btn-tl{background:rgba(58,255,224,.1);color:var(--ac3);border:1px solid rgba(58,255,224,.2)}
.btn-tl:hover{background:rgba(58,255,224,.18)}
.btn-yw{background:rgba(245,158,11,.1);color:var(--warn);border:1px solid rgba(245,158,11,.2)}
.btn-yw:hover{background:rgba(245,158,11,.18)}
.btn-rd{background:rgba(244,63,94,.1);color:var(--err);border:1px solid rgba(244,63,94,.2)}
.btn-rd:hover{background:rgba(244,63,94,.2)}

/* INPUTS */
input,textarea,select{background:var(--s2);border:1px solid var(--b1);border-radius:10px;color:var(--tx);font-family:'Inter',sans-serif;font-size:14px;padding:11px 14px;width:100%;outline:none;transition:.15s;-webkit-appearance:none;appearance:none}
input:focus,textarea:focus,select:focus{border-color:rgba(124,58,255,.6);box-shadow:0 0 0 3px rgba(124,58,255,.12)}
input::placeholder,textarea::placeholder{color:var(--mu)}
label{display:block;font-size:11px;font-weight:600;letter-spacing:.7px;text-transform:uppercase;color:var(--mu);margin-bottom:7px}
.field{margin-bottom:16px}
textarea{resize:vertical;min-height:110px;line-height:1.55}
select option{background:#1c1c30}

/* STATS */
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:24px}
.stat{background:var(--s1);border:1px solid var(--b1);border-radius:16px;padding:18px 20px;position:relative;overflow:hidden}
.stat::after{content:'';position:absolute;top:0;left:0;right:0;height:2px;border-radius:2px}
.stat.s-pu::after{background:linear-gradient(90deg,var(--ac),var(--ac2))}
.stat.s-tl::after{background:linear-gradient(90deg,var(--ac3),#0ef)}
.stat.s-pk::after{background:linear-gradient(90deg,var(--ac2),#ff8c69)}
.stat-n{font-family:'Syne',sans-serif;font-size:30px;font-weight:800;color:#fff;line-height:1}
.stat-l{font-size:12px;color:var(--mu);margin-top:5px}

/* PAGE GRID */
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:14px}
.pcard{background:var(--s1);border:1px solid var(--b1);border-radius:16px;padding:18px;transition:.15s;position:relative;overflow:hidden}
.pcard::before{content:'';position:absolute;top:0;left:0;right:0;height:1px;background:linear-gradient(90deg,transparent,rgba(124,58,255,.35),transparent)}
.pcard:hover{border-color:var(--b2)}
.pc-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:12px}
.pc-title{font-family:'Syne',sans-serif;font-size:15px;font-weight:700;color:#fff;line-height:1.2}
.pc-slug{font-size:11px;color:var(--mu);margin-top:3px;font-family:monospace}
.pc-thumb{width:46px;height:46px;border-radius:9px;object-fit:cover;border:1px solid var(--b1);flex-shrink:0}
.pc-thumb-ph{width:46px;height:46px;border-radius:9px;background:var(--s3);border:1px solid var(--b1);display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0}
.pc-metrics{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}
.pc-m{background:var(--s3);border-radius:8px;padding:8px 10px;text-align:center}
.pc-mn{font-family:'Syne',sans-serif;font-size:20px;font-weight:700;line-height:1}
.pc-ml{font-size:10px;color:var(--mu);margin-top:2px}
.pc-m.cl .pc-mn{color:var(--ac3)}
.pc-m.ld .pc-mn{color:var(--ac2)}
.pc-foot{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
.pc-date{font-size:11px;color:var(--mu)}
.tpl-dot{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:100px;font-size:10px;font-weight:600}
.pc-actions{display:flex;gap:6px;flex-wrap:wrap}

/* TABLE */
.tbl-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse;min-width:480px}
th{text-align:left;font-size:11px;letter-spacing:.7px;text-transform:uppercase;color:var(--mu);padding:10px 16px;border-bottom:1px solid var(--b1);font-weight:600}
td{padding:13px 16px;border-bottom:1px solid rgba(255,255,255,.04);font-size:13px;vertical-align:middle}
tbody tr:last-child td{border-bottom:none}
tbody tr:hover td{background:rgba(255,255,255,.02)}

/* MISC */
.card{background:var(--s1);border:1px solid var(--b1);border-radius:16px}
.sh{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:20px}
.sh-title{font-family:'Syne',sans-serif;font-size:20px;font-weight:800;color:#fff}
.sh-sub{font-size:13px;color:var(--mu2);margin-top:2px}
.empty{text-align:center;padding:60px 20px}
.fbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:20px}
.fp{padding:6px 15px;border-radius:100px;border:1px solid var(--b1);font-size:12px;font-weight:500;cursor:pointer;background:transparent;color:var(--mu2);transition:.15s;font-family:'Inter',sans-serif}
.fp.on,.fp:hover{background:rgba(124,58,255,.18);border-color:rgba(124,58,255,.4);color:#fff}
.badge{display:inline-flex;padding:2px 9px;border-radius:100px;font-size:11px;font-weight:600}
.bg-pu{background:rgba(124,58,255,.15);color:#c4b5fd;border:1px solid rgba(124,58,255,.25)}
.toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%) translateY(16px);background:var(--s2);border:1px solid rgba(58,255,224,.3);border-radius:12px;padding:11px 20px;font-size:13px;color:var(--ac3);font-weight:500;z-index:999;opacity:0;transition:.3s;pointer-events:none;box-shadow:0 8px 30px rgba(0,0,0,.4)}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

/* FORM */
.form-wrap{max-width:660px;margin:0 auto}
.fs{margin-bottom:26px}
.fs-title{font-size:11px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:var(--mu);margin-bottom:14px;padding-bottom:8px;border-bottom:1px solid var(--b1)}
.g2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.tpl-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
.tpl-opt{border:2px solid var(--b1);border-radius:14px;padding:13px;cursor:pointer;transition:.15s}
.tpl-opt input{display:none}
.tpl-opt.sel{border-color:var(--ac);background:rgba(124,58,255,.08)}
.swatches{display:flex;gap:4px;margin-bottom:7px}
.sw{width:14px;height:14px;border-radius:50%}
.tpl-name{font-size:13px;font-weight:600;color:#fff;margin-bottom:2px}
.tpl-desc{font-size:11px;color:var(--mu);line-height:1.4}
.dropz{border:2px dashed var(--b1);border-radius:12px;padding:26px;text-align:center;cursor:pointer;transition:.15s;position:relative}
.dropz:hover{border-color:rgba(124,58,255,.5);background:rgba(124,58,255,.04)}
.dropz input{position:absolute;inset:0;opacity:0;cursor:pointer}
.prev-wrap{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.prev-img{width:66px;height:66px;border-radius:8px;object-fit:cover;border:1px solid var(--b1)}

@media(max-width:600px){
  .nav{padding:0 14px}
  .wrap{padding:16px 14px 60px}
  .stats{grid-template-columns:1fr 1fr}
  .stats .stat:last-child{grid-column:span 2}
  .pgrid{grid-template-columns:1fr}
  .g2{grid-template-columns:1fr}
  .sh{flex-direction:column;align-items:flex-start}
  .sh .btn{width:100%;justify-content:center}
}
@media(max-width:360px){
  .stats{grid-template-columns:1fr}
  .stats .stat:last-child{grid-column:auto}
}
</style>`;

function nav(active) {
  return `<nav class="nav">
    <div class="nav-brand">
      <span class="nav-icon">🎁</span>
      <span class="nav-name">Direct Isca</span>
    </div>
    <div class="nav-links">
      <a href="/admin" class="nav-a${active==='p'?' on':''}">Páginas</a>
      <a href="/admin/leads" class="nav-a${active==='l'?' on':''}">Leads</a>
    </div>
    <a href="/admin/logout" class="nav-out">Sair</a>
  </nav>`;
}

// ── LOGIN ──
function loginPage(err) {
  return HEAD('Direct Isca · Login') + ADMIN_CSS + `
  <style>
    body{display:flex;align-items:center;justify-content:center;min-height:100vh}
    .box{width:100%;max-width:340px;padding:20px}
    .logo-wrap{display:flex;align-items:center;gap:10px;margin-bottom:4px}
    .logo-icon{font-size:28px}
    .logo-txt{font-family:'Syne',sans-serif;font-size:26px;font-weight:800;background:linear-gradient(135deg,#fff,#c4b5fd,#f9a8d4);-webkit-background-clip:text;-webkit-text-fill-color:transparent}
    .sub{font-size:13px;color:var(--mu);margin-bottom:28px}
    .err{background:rgba(244,63,94,.1);border:1px solid rgba(244,63,94,.25);border-radius:10px;padding:10px 14px;color:#fca5a5;font-size:13px;margin-bottom:16px}
    .pin-in{text-align:center;font-size:22px;font-weight:700;letter-spacing:8px;font-family:'Syne',sans-serif}
  </style></head><body>
  <div class="box">
    <div class="logo-wrap"><span class="logo-icon">🎁</span><span class="logo-txt">Direct Isca</span></div>
    <p class="sub">Painel de gerenciamento</p>
    ${err?`<div class="err">${err}</div>`:''}
    <form method="POST" action="/admin/login">
      <div class="field"><label>PIN de acesso</label><input class="pin-in" type="password" name="pin" maxlength="8" autofocus autocomplete="off" placeholder="••••"></div>
      <button type="submit" class="btn btn-p" style="width:100%;padding:14px;font-size:14px">Entrar</button>
    </form>
  </div></body></html>`;
}

// ── DASHBOARD ──
const TPL_META = {
  dark:   {label:'Dark Violet', colors:['#7c3aff','#ff3aad','#0a0a0f']},
  neon:   {label:'Neon Cyber',  colors:['#3affe0','#0ef','#020f0e']},
  fire:   {label:'Fire Gold',   colors:['#ff6b35','#ffd700','#0f0800']},
  brasil: {label:'Brasil',      colors:['#009c3b','#ffdf00','#002776']},
};

function dashPage(pages) {
  const totalClicks = pages.reduce((a,p)=>a+(p.clicks||0),0);
  const totalLeads  = pages.reduce((a,p)=>a+(p.leads||0),0);
  return HEAD('Direct Isca · Painel') + ADMIN_CSS + `</head><body>
  ${nav('p')}
  <div class="wrap">
    <div class="stats">
      <div class="stat s-pu"><div class="stat-n">${pages.length}</div><div class="stat-l">Páginas criadas</div></div>
      <div class="stat s-tl"><div class="stat-n">${totalClicks}</div><div class="stat-l">Cliques totais</div></div>
      <div class="stat s-pk"><div class="stat-n">${totalLeads}</div><div class="stat-l">Leads capturados</div></div>
    </div>
    <div class="sh">
      <div><div class="sh-title">Suas páginas</div><div class="sh-sub">${pages.length} página${pages.length!==1?'s':''}</div></div>
      <a href="/admin/pages/new" class="btn btn-p">+ Nova página</a>
    </div>
    ${pages.length===0 ? `<div class="card empty"><p style="font-size:32px;margin-bottom:10px">📄</p><p style="color:var(--mu2);margin-bottom:16px">Nenhuma página ainda.</p><a href="/admin/pages/new" class="btn btn-p">Criar primeira página</a></div>` : `
    <div class="pgrid">
      ${pages.map(p => {
        const imgs = JSON.parse(p.images||'[]');
        const tpl  = TPL_META[p.template]||TPL_META.dark;
        const date = new Date(p.created_at).toLocaleDateString('pt-BR');
        return `<div class="pcard">
          <div class="pc-top">
            <div><div class="pc-title">${p.title}</div><div class="pc-slug">/${p.slug}</div></div>
            ${imgs[0]?`<img src="${imgs[0]}" class="pc-thumb">`:`<div class="pc-thumb-ph">🖼</div>`}
          </div>
          <div class="pc-metrics">
            <div class="pc-m cl"><div class="pc-mn">${p.clicks||0}</div><div class="pc-ml">cliques</div></div>
            <div class="pc-m ld"><div class="pc-mn">${p.leads||0}</div><div class="pc-ml">leads</div></div>
          </div>
          <div class="pc-foot">
            <div class="tpl-dot" style="background:${tpl.colors[0]}22;border:1px solid ${tpl.colors[0]}44;color:${tpl.colors[0]}">
              <span style="width:6px;height:6px;border-radius:50%;background:${tpl.colors[0]};display:inline-block"></span>${tpl.label}
            </div>
            <div class="pc-date">${date}</div>
          </div>
          <div class="pc-actions">
            <button class="btn btn-sm btn-tl" onclick="cpLink('${p.slug}')">Copiar link</button>
            <a href="/${p.slug}" target="_blank" class="btn btn-sm btn-g">Ver</a>
            <a href="/admin/pages/${p.id}/edit" class="btn btn-sm btn-g">Editar</a>
            <form method="POST" action="/admin/pages/${p.id}/duplicate" style="display:inline">
              <button type="submit" class="btn btn-sm btn-yw">Duplicar</button>
            </form>
            <form method="POST" action="/admin/pages/${p.id}/delete" style="display:inline" onsubmit="return confirm('Deletar?')">
              <button type="submit" class="btn btn-sm btn-rd">Del</button>
            </form>
          </div>
        </div>`;
      }).join('')}
    </div>`}
  </div>
  <div class="toast" id="toast">Link copiado!</div>
  <script>
    function cpLink(slug){
      navigator.clipboard.writeText(location.origin+'/'+slug);
      var t=document.getElementById('toast');
      t.classList.add('show');
      setTimeout(function(){t.classList.remove('show')},2200);
    }
  </script>
  </body></html>`;
}

// ── FORM ──
function formPage(page) {
  const isEdit = !!page;
  const imgs   = page ? JSON.parse(page.images||'[]') : [];
  const cur    = page ? page.template : 'dark';
  const tpls   = [
    {id:'dark',   label:'Dark Violet', desc:'Roxo/rosa escuro e futurista', colors:['#7c3aff','#ff3aad','#0a0a0f']},
    {id:'neon',   label:'Neon Cyber',  desc:'Verde neon tecnológico',       colors:['#3affe0','#00eeff','#020f0e']},
    {id:'fire',   label:'Fire Gold',   desc:'Laranja/dourado, urgência',    colors:['#ff6b35','#ffd700','#0f0800']},
    {id:'brasil', label:'Brasil',      desc:'Verde/amarelo nacional',       colors:['#009c3b','#ffdf00','#002776']},
  ];
  return HEAD((isEdit?'Editar':'Nova')+' Página · Direct Isca') + ADMIN_CSS + `</head><body>
  ${nav('p')}
  <div class="wrap"><div class="form-wrap">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:22px;flex-wrap:wrap">
      <a href="/admin" class="btn btn-g btn-sm">← Voltar</a>
      <div class="sh-title">${isEdit?'Editar: '+page.title:'Nova página'}</div>
    </div>
    <form method="POST" action="${isEdit?'/admin/pages/'+page.id+'/update':'/admin/pages'}" enctype="multipart/form-data">
      <div class="fs">
        <div class="fs-title">Informações</div>
        <div class="g2">
          <div class="field"><label>Título *</label><input type="text" name="title" value="${isEdit?page.title:''}" required placeholder="Ex: Prompt 8K Ultra"></div>
          <div class="field"><label>Link VSL (destino do lead)</label><input type="url" name="vsl_url" value="${isEdit?page.vsl_url:''}" placeholder="https://..."></div>
        </div>
        <div class="field"><label>Subtítulo (abaixo do título)</label><input type="text" name="subtitle" value="${isEdit?page.subtitle:''}" placeholder="Cole no Gemini com sua foto e veja a IA transformar em segundos — tenha esse resultado:"></div>
        <div class="field"><label>Prompt (texto que o cliente copia) *</label><textarea name="prompt" required>${isEdit?page.prompt:''}</textarea></div>
      </div>
      <div class="fs">
        <div class="fs-title">Template visual</div>
        <div class="tpl-grid">
          ${tpls.map(t=>`<label class="tpl-opt${cur===t.id?' sel':''}" onclick="selT(this)">
            <input type="radio" name="template" value="${t.id}" ${cur===t.id?'checked':''}>
            <div class="swatches">${t.colors.map(c=>`<div class="sw" style="background:${c}"></div>`).join('')}</div>
            <div class="tpl-name">${t.label}</div>
            <div class="tpl-desc">${t.desc}</div>
          </label>`).join('')}
        </div>
      </div>
      <div class="fs">
        <div class="fs-title">Imagens (1 = fixa · 2+ = carrossel automático)</div>
        ${isEdit&&imgs.length?`
          <div style="margin-bottom:12px">
            <p style="font-size:12px;color:var(--mu2);margin-bottom:8px">Imagens atuais:</p>
            <div class="prev-wrap">${imgs.map(i=>`<img src="${i}" class="prev-img">`).join('')}</div>
            <label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;font-size:13px;text-transform:none;letter-spacing:0;color:var(--mu2);width:auto">
              <input type="checkbox" name="keep_images" checked style="width:auto;padding:0;accent-color:var(--ac)"> Manter imagens atuais
            </label>
          </div>`:''}
        <div class="dropz">
          <input type="file" name="images" multiple accept="image/*" onchange="prevF(this)">
          <p style="font-size:14px;color:var(--mu2)">Toque aqui para adicionar imagens</p>
          <p style="font-size:12px;color:var(--mu);margin-top:4px">PNG · JPG · WEBP · máx 20MB</p>
        </div>
        <div class="prev-wrap" id="pv"></div>
      </div>
      <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap">
        <a href="/admin" class="btn btn-g">Cancelar</a>
        <button type="submit" class="btn btn-p">${isEdit?'Salvar':'Criar página'}</button>
      </div>
    </form>
  </div></div>
  <script>
    function selT(el){document.querySelectorAll('.tpl-opt').forEach(function(e){e.classList.remove('sel')});el.classList.add('sel')}
    function prevF(input){var g=document.getElementById('pv');g.innerHTML='';Array.from(input.files).forEach(function(f){var i=document.createElement('img');i.className='prev-img';i.src=URL.createObjectURL(f);g.appendChild(i)})}
  </script>
  </body></html>`;
}

// ── LEADS ──
function leadsPage(leads, pages, q) {
  const qs = new URLSearchParams(q).toString();
  const filters = [{v:'',l:'Todos'},{v:'today',l:'Hoje'},{v:'week',l:'7 dias'},{v:'month',l:'30 dias'},{v:'custom',l:'Período'}];
  return HEAD('Leads · Direct Isca') + ADMIN_CSS + `</head><body>
  ${nav('l')}
  <div class="wrap">
    <div class="sh">
      <div><div class="sh-title">Leads</div><div class="sh-sub">${leads.length} lead${leads.length!==1?'s':''}</div></div>
      <a href="/admin/leads/export?${qs}" class="btn btn-g btn-sm">Exportar CSV</a>
    </div>
    <form method="GET" action="/admin/leads" id="ff">
      <div class="fbar">
        ${filters.map(f=>`<button type="button" class="fp${(q.filter||'')=== f.v?' on':''}" onclick="setF('${f.v}')">${f.l}</button>`).join('')}
        <div id="cr" style="display:${q.filter==='custom'?'flex':'none'};gap:8px;align-items:center;flex-wrap:wrap">
          <input type="date" name="from" value="${q.from||''}" onchange="this.form.submit()" style="width:140px">
          <span style="color:var(--mu);font-size:12px">até</span>
          <input type="date" name="to" value="${q.to||''}" onchange="this.form.submit()" style="width:140px">
        </div>
        <select name="page_slug" onchange="this.form.submit()" style="width:auto;max-width:190px">
          <option value="">Todas as páginas</option>
          ${pages.map(p=>`<option value="${p.slug}"${q.page_slug===p.slug?' selected':''}>${p.title}</option>`).join('')}
        </select>
        <input type="hidden" name="filter" id="fi" value="${q.filter||''}">
      </div>
    </form>
    <div class="card">
      ${leads.length===0?`<div class="empty"><p style="font-size:32px;margin-bottom:10px">📭</p><p style="color:var(--mu2)">Nenhum lead encontrado.</p></div>`:`
      <div class="tbl-wrap"><table>
        <thead><tr><th>Nome</th><th>WhatsApp</th><th>Página</th><th>Data</th></tr></thead>
        <tbody>
          ${leads.map(l=>`<tr>
            <td style="font-weight:600;color:#fff">${l.nome}</td>
            <td><a href="https://wa.me/55${l.telefone.replace(/\D/g,'')}" target="_blank" style="color:var(--ac3)">${l.telefone}</a></td>
            <td><span class="badge bg-pu">${l.page_title}</span></td>
            <td style="color:var(--mu);font-size:12px">${new Date(l.created_at).toLocaleString('pt-BR')}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`}
    </div>
  </div>
  <script>
    function setF(v){
      document.getElementById('fi').value=v;
      document.getElementById('cr').style.display=v==='custom'?'flex':'none';
      if(v!=='custom') document.getElementById('ff').submit();
    }
  </script>
  </body></html>`;
}

// ═══════════════════════════════════════════════════════════════════════════
// PUBLIC PAGE
// ═══════════════════════════════════════════════════════════════════════════
function publicPage(page) {
  const images = JSON.parse(page.images||'[]');
  const multi  = images.length > 1;
  const single = images.length === 1;

  const subtitle = (page.subtitle && page.subtitle.trim())
    ? page.subtitle
    : 'Cole esse prompt no Gemini com qualquer foto sua e veja a IA transformar em segundos — tenha esse resultado:';

  const T = {
    dark:   {bg:'#0a0a0f',bg2:'#12121a',g1:'rgba(124,58,255,.18)',g2:'rgba(255,58,173,.12)',g3:'rgba(58,255,224,.06)',a1:'#7c3aff',a2:'#ff3aad',a3:'#3affe0',btn:'linear-gradient(135deg,#7c3aff,#c026d3,#ff3aad)',bsh:'rgba(124,58,255,.45)',pbtn:'linear-gradient(135deg,#ff3aad,#7c3aff)',bb:'rgba(124,58,255,.2)',bbd:'rgba(124,58,255,.35)',bbt:'#a78bfa',cb:'rgba(124,58,255,.2)',cg:'rgba(124,58,255,.12)',tx:'#f0eeff',mu:'#9d9ab8'},
    neon:   {bg:'#020f0e',bg2:'#041512',g1:'rgba(58,255,224,.15)',g2:'rgba(0,238,255,.1)',g3:'rgba(124,58,255,.05)',a1:'#3affe0',a2:'#00eeff',a3:'#7c3aff',btn:'linear-gradient(135deg,#3affe0,#00c8d4,#0099ff)',bsh:'rgba(58,255,224,.35)',pbtn:'linear-gradient(135deg,#00eeff,#3affe0)',bb:'rgba(58,255,224,.12)',bbd:'rgba(58,255,224,.3)',bbt:'#3affe0',cb:'rgba(58,255,224,.2)',cg:'rgba(58,255,224,.08)',tx:'#e0fffc',mu:'#7ab8b2'},
    fire:   {bg:'#0f0800',bg2:'#1a0f02',g1:'rgba(255,107,53,.18)',g2:'rgba(255,215,0,.1)',g3:'rgba(255,50,50,.06)',a1:'#ff6b35',a2:'#ffd700',a3:'#ffaa00',btn:'linear-gradient(135deg,#ff6b35,#ff3a00,#ffd700)',bsh:'rgba(255,107,53,.45)',pbtn:'linear-gradient(135deg,#ffd700,#ff6b35)',bb:'rgba(255,107,53,.15)',bbd:'rgba(255,107,53,.3)',bbt:'#ffd700',cb:'rgba(255,107,53,.2)',cg:'rgba(255,107,53,.08)',tx:'#fff5e0',mu:'#b8956a'},
    brasil: {bg:'#011a0a',bg2:'#02250e',g1:'rgba(0,156,59,.2)',g2:'rgba(255,223,0,.1)',g3:'rgba(0,39,118,.1)',a1:'#00c04b',a2:'#ffdf00',a3:'#4da6ff',btn:'linear-gradient(135deg,#009c3b,#00c04b,#ffdf00)',bsh:'rgba(0,192,75,.4)',pbtn:'linear-gradient(135deg,#ffdf00,#009c3b)',bb:'rgba(0,156,59,.15)',bbd:'rgba(0,156,59,.35)',bbt:'#4ade80',cb:'rgba(0,156,59,.2)',cg:'rgba(0,156,59,.1)',tx:'#f0fff4',mu:'#6b9e7a'},
  };
  const t = T[page.template] || T.dark;

  const carouselItems = multi
    ? [...images,...images].map(src=>`<img src="${src}" alt="" loading="eager">`).join('')
    : '';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="theme-color" content="${t.bg}">
<title>${page.title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Syne:wght@700;800;900&family=DM+Sans:opsz,wght@9..40,300;9..40,400;9..40,500&display=swap" rel="stylesheet">
<style>
*, *::before, *::after { margin:0; padding:0; box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
html { overflow-x:hidden; }
body { background:${t.bg}; color:${t.tx}; font-family:'DM Sans',sans-serif; min-height:100vh; overflow-x:hidden; -webkit-font-smoothing:antialiased; }
body::before { content:''; position:fixed; inset:0; background:radial-gradient(ellipse 90% 50% at 10% 5%,${t.g1},transparent 55%),radial-gradient(ellipse 70% 45% at 90% 85%,${t.g2},transparent 50%),radial-gradient(ellipse 60% 40% at 50% 50%,${t.g3},transparent 55%); pointer-events:none; z-index:0; }

/* WRAPPER */
.pg { position:relative; z-index:1; width:100%; max-width:500px; margin:0 auto; padding-bottom:80px; }

/* BADGE */
.badge-row { display:flex; justify-content:center; padding:28px 20px 0; animation:fdn .5s ease both; }
.badge-inner { background:${t.bb}; border:1px solid ${t.bbd}; border-radius:100px; padding:5px 16px; font-size:10px; font-weight:600; letter-spacing:2.5px; text-transform:uppercase; color:${t.bbt}; }

/* HEADLINE */
.hl { padding:20px 24px 0; text-align:center; animation:fdn .6s .08s ease both; }
.hl h1 { font-family:'Syne',sans-serif; font-size:clamp(32px,9vw,46px); font-weight:900; line-height:1.05; letter-spacing:-1.5px; background:linear-gradient(140deg,#fff 0%,${t.a1} 45%,${t.a2} 80%,${t.a3} 100%); -webkit-background-clip:text; -webkit-text-fill-color:transparent; background-clip:text; }
.hl .sub { margin:14px auto 0; font-size:15px; line-height:1.65; color:${t.mu}; font-weight:400; max-width:360px; }
.hl .sub strong { color:${t.tx}; font-weight:500; }

/* IMAGE SECTION */
.img-sec { margin:28px 16px 0; border-radius:22px; overflow:hidden; border:1px solid ${t.cb}; box-shadow:0 4px 40px rgba(0,0,0,.5),0 0 60px ${t.cg}; animation:fup .6s .15s ease both; }
.img-sec img.solo { width:100%; display:block; max-height:320px; object-fit:cover; }

/* CAROUSEL */
.car-outer { width:100%; overflow:hidden; }
.car-track { display:flex; gap:10px; padding:6px; animation:carscroll 22s linear infinite; }
.car-track img { height:260px; width:auto; flex-shrink:0; border-radius:14px; object-fit:cover; display:block; }

/* CTA */
.cta { margin:24px 16px 0; animation:fup .6s .22s ease both; }
.btn-copy { width:100%; padding:20px 24px; border:none; border-radius:18px; background:${t.btn}; color:#fff; font-family:'Syne',sans-serif; font-size:16px; font-weight:800; letter-spacing:.5px; cursor:pointer; position:relative; overflow:hidden; box-shadow:0 4px 28px ${t.bsh},inset 0 0 0 1px rgba(255,255,255,.1); -webkit-appearance:none; transition:transform .15s; }
.btn-copy:active { transform:scale(.97); }
.btn-copy::before { content:''; position:absolute; top:0; left:-100%; width:100%; height:100%; background:linear-gradient(90deg,transparent,rgba(255,255,255,.15),transparent); animation:shimmer 2.5s ease-in-out infinite; }
.copy-ok { text-align:center; margin-top:10px; font-size:13px; color:${t.a3}; height:18px; opacity:0; transition:opacity .25s; }
.copy-ok.show { opacity:1; }

/* GEMINI LINK */
.glink { display:flex; align-items:center; justify-content:center; gap:7px; margin:14px 16px 0; padding:13px; border-radius:14px; color:${t.mu}; font-size:13px; text-decoration:none; border:1px solid transparent; animation:fup .6s .28s ease both; }
.glink:hover { background:rgba(255,255,255,.04); border-color:rgba(255,255,255,.08); }

/* OVERLAY */
.ov { position:fixed; inset:0; background:rgba(4,4,12,.88); backdrop-filter:blur(16px); -webkit-backdrop-filter:blur(16px); z-index:200; display:flex; align-items:flex-end; justify-content:center; padding:0 12px 20px; opacity:0; pointer-events:none; transition:opacity .35s ease; }
.ov.show { opacity:1; pointer-events:all; }

/* POPUP */
.popup { width:100%; max-width:460px; background:linear-gradient(160deg,${t.bg2},${t.bg}); border:1px solid ${t.cb}; border-radius:26px 26px 20px 20px; padding:36px 24px 26px; position:relative; overflow:hidden; transform:translateY(60px); transition:transform .45s cubic-bezier(.34,1.5,.64,1); box-shadow:0 -4px 50px ${t.cg},0 30px 70px rgba(0,0,0,.6); }
.ov.show .popup { transform:translateY(0); }
.popup::before { content:''; position:absolute; top:0; left:8%; right:8%; height:1px; background:linear-gradient(90deg,transparent,${t.a1},${t.a2},transparent); }
.pop-icon { position:absolute; top:-18px; left:50%; transform:translateX(-50%); font-size:40px; filter:drop-shadow(0 0 18px rgba(255,215,0,.7)); animation:bonce 1s ease-in-out infinite; }
.pop-tag { display:inline-block; background:${t.bb}; border:1px solid ${t.bbd}; border-radius:100px; padding:4px 14px; font-size:10px; font-weight:600; letter-spacing:2px; text-transform:uppercase; color:${t.bbt}; margin-bottom:12px; }
.popup h2 { font-family:'Syne',sans-serif; font-size:23px; font-weight:800; line-height:1.2; background:linear-gradient(135deg,#fff,${t.a1},${t.a2}); -webkit-background-clip:text; -webkit-text-fill-color:transparent; background-clip:text; margin-bottom:10px; }
.popup p { font-size:14px; color:${t.mu}; line-height:1.65; margin-bottom:18px; }
.popup p strong { color:${t.tx}; }
.fg { margin-bottom:14px; }
.fg label { display:block; font-size:10px; font-weight:600; letter-spacing:.8px; text-transform:uppercase; color:${t.mu}; margin-bottom:6px; }
.fg input { width:100%; padding:14px 15px; background:rgba(255,255,255,.05); border:1px solid ${t.cb}; border-radius:12px; color:${t.tx}; font-family:'DM Sans',sans-serif; font-size:15px; outline:none; transition:.2s; -webkit-appearance:none; }
.fg input:focus { border-color:${t.a1}; box-shadow:0 0 0 3px ${t.bsh}33; }
.fg input::placeholder { color:rgba(157,154,184,.4); }
.fg input.err { border-color:#f43f5e; }
.btn-pop { width:100%; padding:18px; border:none; border-radius:15px; background:${t.pbtn}; color:#fff; font-family:'Syne',sans-serif; font-size:14px; font-weight:800; cursor:pointer; position:relative; overflow:hidden; box-shadow:0 4px 24px ${t.bsh}; -webkit-appearance:none; transition:transform .15s; }
.btn-pop:active { transform:scale(.97); }
.btn-pop::before { content:''; position:absolute; top:0; left:-100%; width:100%; height:100%; background:linear-gradient(90deg,transparent,rgba(255,255,255,.2),transparent); animation:shimmer 2s ease-in-out infinite; }
.btn-pop span { position:relative; z-index:1; }
.pop-close { display:block; text-align:center; margin-top:13px; font-size:12px; color:rgba(157,154,184,.45); cursor:pointer; padding:4px; }
.screen { display:none; }
.screen.active { display:block; }

/* GIFT */
.gift-area { text-align:center; }
.gift-wrap { position:relative; width:110px; height:120px; margin:0 auto 22px; }
.g-box { position:absolute; bottom:0; left:50%; transform:translateX(-50%); }
.g-body { width:76px; height:56px; background:${t.pbtn}; border-radius:5px 5px 9px 9px; position:relative; overflow:hidden; box-shadow:0 8px 28px ${t.bsh}; }
.g-ribv { position:absolute; left:50%; top:0; bottom:0; width:13px; background:rgba(255,255,255,.25); transform:translateX(-50%); }
.g-lid { width:82px; height:24px; background:${t.btn}; border-radius:5px; position:relative; left:-3px; margin-bottom:2px; display:flex; align-items:center; justify-content:center; transform-origin:center bottom; transition:transform .6s cubic-bezier(.34,1.56,.64,1), opacity .4s; z-index:2; }
.g-lid.open { transform:translateY(-52px) rotate(-25deg); opacity:0; }
.g-rib { width:16px; height:100%; background:rgba(255,255,255,.3); border-radius:3px; }
.g-stars { position:absolute; inset:0; pointer-events:none; }
.g-star { position:absolute; font-size:17px; animation:starPop .8s ease forwards; opacity:0; }
.success-msg { opacity:0; transition:opacity .5s; }
.success-msg.show { opacity:1; }

/* PARTICLES */
.pts { position:fixed; inset:0; pointer-events:none; z-index:199; overflow:hidden; opacity:0; transition:opacity .3s; }
.pts.show { opacity:1; }
.pt { position:absolute; border-radius:50%; animation:ptfall linear forwards; }

/* ANIMATIONS */
@keyframes fdn { from{opacity:0;transform:translateY(-14px)} to{opacity:1;transform:translateY(0)} }
@keyframes fup { from{opacity:0;transform:translateY(18px)} to{opacity:1;transform:translateY(0)} }
@keyframes shimmer { 0%{left:-100%} 100%{left:200%} }
@keyframes bonce { 0%,100%{transform:translateX(-50%) translateY(0)} 50%{transform:translateX(-50%) translateY(-7px)} }
@keyframes carscroll { 0%{transform:translateX(0)} 100%{transform:translateX(var(--dist,0px))} }
@keyframes ptfall { 0%{transform:translateY(-20px) rotate(0deg);opacity:1} 100%{transform:translateY(100vh) rotate(360deg);opacity:0} }
@keyframes starPop { 0%{transform:translate(0,0) scale(0);opacity:1} 60%{opacity:1} 100%{transform:translate(var(--tx),var(--ty)) scale(1.2);opacity:0} }
</style>
</head>
<body>

<div class="pg">
  <div class="badge-row"><div class="badge-inner">Exclusivo · TikTok Shop IA</div></div>

  <div class="hl">
    <h1>${page.title}</h1>
    <p class="sub">${subtitle}</p>
  </div>

  <div class="img-sec" id="imgSec">
    ${single ? `<img class="solo" src="${images[0]}" alt="">` : ''}
    ${multi  ? `<div class="car-outer"><div class="car-track" id="carTrack">${carouselItems}</div></div>` : ''}
  </div>

  <div class="cta">
    <button class="btn-copy" id="btnCopy">CLIQUE AQUI PARA COPIAR PROMPT</button>
    <div class="copy-ok" id="copyOk">Prompt copiado!</div>
  </div>

  <a class="glink" href="https://gemini.google.com" target="_blank">
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
    Abrir no Gemini e colar o prompt
  </a>
</div>

<div class="pts" id="pts"></div>

<div class="ov" id="ov">
  <div class="popup">

    <!-- TELA 1 -->
    <div class="screen active" id="sc1">
      <div class="pop-icon">🎁</div>
      <div class="pop-tag">Presente especial para você</div>
      <h2>Você ganhou um bônus surpresa!</h2>
      <p>Preparei um <strong>material exclusivo</strong> que vai turbinar seus resultados. Só quem chegou até aqui tem acesso.</p>
      <button class="btn-pop" id="btnWant"><span>QUERO RECEBER MEU PRESENTE</span></button>
      <span class="pop-close" id="btnClose1">Não, obrigado</span>
    </div>

    <!-- TELA 2 -->
    <div class="screen" id="sc2">
      <div class="pop-icon" style="font-size:34px">🔒</div>
      <div class="pop-tag">Quase lá...</div>
      <h2>Desbloqueie seu presente</h2>
      <p>Coloque seus dados para liberar o acesso ao bônus exclusivo.</p>
      <div class="fg"><label>Seu nome</label><input type="text" id="iNome" placeholder="Como posso te chamar?" autocomplete="off"></div>
      <div class="fg"><label>Seu WhatsApp</label><input type="tel" id="iTel" placeholder="(00) 00000-0000" inputmode="numeric" autocomplete="off"></div>
      <button class="btn-pop" id="btnSub"><span>DESBLOQUEAR PRESENTE</span></button>
      <span class="pop-close" id="btnClose2">Cancelar</span>
    </div>

    <!-- TELA 3 -->
    <div class="screen" id="sc3">
      <div class="gift-area">
        <div class="gift-wrap">
          <div class="g-box">
            <div class="g-lid" id="gLid"><div class="g-rib"></div></div>
            <div class="g-body"><div class="g-ribv"></div></div>
          </div>
          <div class="g-stars" id="gStars"></div>
        </div>
        <div class="success-msg" id="sMsg">
          <div class="pop-tag" style="margin:0 auto 10px">Presente desbloqueado!</div>
          <h2 style="margin-bottom:10px">Seu acesso está pronto!</h2>
          <p style="margin-bottom:20px">Clique abaixo e acesse o conteúdo exclusivo agora.</p>
          <button class="btn-pop" id="btnVsl"><span>DESBLOQUEAR AULA SECRETA</span></button>
        </div>
      </div>
    </div>

  </div>
</div>

<script>
(function() {
  var PROMPT = ${JSON.stringify(page.prompt)};
  var SLUG   = ${JSON.stringify(page.slug)};
  var VSL    = ${JSON.stringify(page.vsl_url||'')};
  var MULTI  = ${JSON.stringify(multi)};
  var A1     = '${t.a1}'; var A2 = '${t.a2}'; var A3 = '${t.a3}';

  // ── CAROUSEL ──
  if (MULTI) {
    var track = document.getElementById('carTrack');
    function setupCar() {
      var imgs = track.querySelectorAll('img');
      var half = imgs.length / 2;
      var w = 0;
      for (var i = 0; i < half; i++) {
        w += imgs[i].offsetWidth + 10;
      }
      if (w < 10) { setTimeout(setupCar, 300); return; }
      track.style.setProperty('--dist', '-' + w + 'px');
      track.style.width = (w * 2) + 'px';
    }
    var imgs = track.querySelectorAll('img');
    var loaded = 0;
    function onLoad() { loaded++; if (loaded >= imgs.length) setupCar(); }
    for (var i = 0; i < imgs.length; i++) {
      if (imgs[i].complete) onLoad();
      else imgs[i].addEventListener('load', onLoad);
    }
    setTimeout(setupCar, 1500);
  }

  // ── CLICK TRACKING ──
  try {
    fetch('/api/click/' + SLUG, {method:'POST'});
  } catch(e) {}

  // ── COPY PROMPT ──
  document.getElementById('btnCopy').addEventListener('click', function() {
    function showOk() {
      var el = document.getElementById('copyOk');
      el.classList.add('show');
      setTimeout(function() { el.classList.remove('show'); }, 2500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(PROMPT).then(showOk).catch(fallback);
    } else {
      fallback();
    }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = PROMPT;
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      try { document.execCommand('copy'); } catch(e) {}
      ta.remove();
      showOk();
    }
  });

  // ── POPUP ──
  var ov  = document.getElementById('ov');
  var sc1 = document.getElementById('sc1');
  var sc2 = document.getElementById('sc2');
  var sc3 = document.getElementById('sc3');

  function showScreen(s) {
    sc1.className = 'screen'; sc2.className = 'screen'; sc3.className = 'screen';
    s.className = 'screen active';
  }

  function openPopup() {
    spawnPts();
    ov.classList.add('show');
    var p = document.getElementById('pts');
    p.classList.add('show');
    setTimeout(function() { p.classList.remove('show'); }, 3000);
  }

  function closePopup() {
    ov.classList.remove('show');
  }

  setTimeout(openPopup, 5000);

  document.getElementById('btnClose1').addEventListener('click', closePopup);
  document.getElementById('btnClose2').addEventListener('click', closePopup);

  document.getElementById('btnWant').addEventListener('click', function() {
    showScreen(sc2);
    setTimeout(function() {
      var n = document.getElementById('iNome');
      if (n) n.focus();
    }, 400);
  });

  document.getElementById('btnSub').addEventListener('click', function() {
    var nome = document.getElementById('iNome').value.trim();
    var tel  = document.getElementById('iTel').value.trim();
    document.getElementById('iNome').classList.toggle('err', !nome);
    document.getElementById('iTel').classList.toggle('err', !tel);
    if (!nome || !tel) return;

    try {
      fetch('/api/lead', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({nome:nome, telefone:tel, slug:SLUG})
      });
    } catch(e) {}

    showScreen(sc3);

    setTimeout(function() {
      document.getElementById('gLid').classList.add('open');
      spawnStars();
      spawnPts();
      setTimeout(function() {
        var sm = document.getElementById('sMsg');
        sm.classList.add('show');
      }, 900);
    }, 700);
  });

  document.getElementById('btnVsl').addEventListener('click', function() {
    if (VSL) window.open(VSL, '_blank');
    closePopup();
  });

  // ── STARS ──
  function spawnStars() {
    var c = document.getElementById('gStars');
    var em = ['★','✦','✶','✸','❋'];
    var cols = [A1, A2, A3, '#ffd700', '#fff'];
    for (var i = 0; i < 10; i++) {
      var s = document.createElement('div');
      s.className = 'g-star';
      var ang = (i / 10) * 360;
      var dist = 45 + Math.random() * 40;
      var tx = Math.cos(ang * Math.PI / 180) * dist;
      var ty = Math.sin(ang * Math.PI / 180) * dist;
      s.style.cssText = 'left:50%;top:40%;--tx:'+tx+'px;--ty:'+ty+'px;animation-delay:'+Math.random()*.3+'s;color:'+cols[Math.floor(Math.random()*5)];
      s.textContent = em[Math.floor(Math.random()*5)];
      c.appendChild(s);
    }
  }

  // ── PARTICLES ──
  function spawnPts() {
    var c = document.getElementById('pts');
    var cols = [A1, A2, A3, '#ffd700', '#fff'];
    for (var i = 0; i < 45; i++) {
      var p = document.createElement('div');
      p.className = 'pt';
      var sz = 4 + Math.random() * 6;
      var top = -10 - Math.random() * 20;
      p.style.left = (Math.random() * 100) + '%';
      p.style.top  = top + 'px';
      p.style.background = cols[Math.floor(Math.random() * 5)];
      p.style.width  = sz + 'px';
      p.style.height = sz + 'px';
      p.style.animationDuration  = (1.5 + Math.random() * 2) + 's';
      p.style.animationDelay     = (Math.random() * 0.8) + 's';
      p.style.borderRadius = Math.random() > 0.5 ? '50%' : '3px';
      p.style.opacity = 0.6 + Math.random() * 0.4;
      c.appendChild(p);
      setTimeout(function(el) { return function() { el.remove(); }; }(p), 4000);
    }
  }

})();
</script>
</body>
</html>`;
}
