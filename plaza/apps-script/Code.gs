/**
 * 人脈廣場｜Google Apps Script 後端
 * - setup():執行一次，在你的 Google 帳號建立私人資料表（成員 / 介紹需求 / 找廠商需求）
 * - doPost:網站的「我想加入」「請幫我介紹」「請 Ryan 幫我找廠商」直接寫進資料表，並寄通知信
 * - doGet:公開 API，只輸出已核准成員的白名單欄位（絕不含手機、Email、LINE）
 * - doGet?admin=1:私人後台，只有 OWNER 這個 Google 帳號能開
 * - 一頁式介紹的照片與作品圖片存在雲端硬碟「人脈廣場圖片」資料夾：審核前不公開，核准上架後才公開，不通過的自動刪除
 * - 防護：試算表公式注入、每日送出／圖片／通知信上限、同一聯絡方式每天最多 3 筆
 * - 每週一凌晨 3 點自動備份資料表到「人脈廣場備份」資料夾（保留最近 12 份）；也可以手動執行 backupNow()
 * - 私人後台的介面程式全部內建在本檔，不再從 GitHub 載入
 *
 * 更新程式碼後：先執行一次 setup()（補新欄位、建立資料夾與每週備份排程、授權），
 * 再到「部署 → 管理部署作業」把兩個部署都編輯成「新版本」，網址才不會變。
 * 本檔最後的 ADMIN_ASSETS 由 build.py 從 admin.css、avatar.js、admin-ui.js 產生，請勿手動修改。
 */
const OWNER = 'ryan.ttm81127@gmail.com';
const PAGES = 'https://ryan81127.github.io/amway-life-game/plaza/';

const SHEETS = {
  member: { name: '成員', cols: ['id', 'created_at', 'name', 'industry', 'title', 'city', 'short_intro', 'services', 'can_help_with', 'looking_for', 'profile_url', 'avatar', 'phone', 'email', 'line_id', 'source_circle', 'consent', 'approved', 'active', 'note', 'photo', 'links', 'works', 'img_public'] },
  match: { name: '介紹需求', cols: ['id', 'created_at', 'status', 'requester', 'contact', 'target_id', 'target_name', 'target_industry', 'why', 'need', 'next_step', 'note'] },
  need: { name: '找廠商需求', cols: ['id', 'created_at', 'status', 'need', 'detail', 'area', 'timeline', 'requester', 'contact', 'note'] }
};
const PUBLIC = ['id', 'name', 'industry', 'title', 'city', 'short_intro', 'services', 'can_help_with', 'looking_for', 'profile_url', 'avatar', 'photo', 'links', 'works'];
const STATUS = { match: ['新需求', '已聯絡', '已介紹', '洽談中', '成交', '不處理'], need: ['新需求', '尋找中', '已找到廠商', '已介紹', '不處理'] };
const LIMIT = { allPerDay: 200, joinPerDay: 60, imgPerDay: 150, mailPerDay: 80, perContactPerDay: 3 };
const REQUIRED = { member: ['name', 'industry', 'title', 'short_intro', 'services', 'looking_for'], match: ['requester', 'contact', 'why'], need: ['need', 'detail', 'requester', 'contact'] };

/* ---------- 一次性設定 ---------- */
function setup() {
  const P = PropertiesService.getScriptProperties();
  let ss = P.getProperty('SHEET_ID') && SpreadsheetApp.openById(P.getProperty('SHEET_ID'));
  if (!ss) { ss = SpreadsheetApp.create('人脈廣場資料庫（私人）'); P.setProperty('SHEET_ID', ss.getId()); }
  Object.keys(SHEETS).forEach((k, i) => {
    const def = SHEETS[k];
    let sh = ss.getSheetByName(def.name);
    if (!sh) sh = i === 0 && ss.getSheets()[0].getLastRow() === 0 ? ss.getSheets()[0].setName(def.name) : ss.insertSheet(def.name);
    if (sh.getLastRow() === 0) { sh.appendRow(def.cols); sh.setFrozenRows(1); }
    head_(sh, def.cols);
    sh.getRange(1, 1, 1, sh.getLastColumn()).setFontWeight('bold').setBackground('#f6f1e7');
  });
  const folder = imgFolder_();
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'weeklyBackup'))
    ScriptApp.newTrigger('weeklyBackup').timeBased().everyWeeks(1).onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(3).create();
  Logger.log('資料表已就緒：' + ss.getUrl());
  Logger.log('圖片資料夾：' + folder.getUrl());
  Logger.log('每週備份已排程（每週一凌晨 3 點），備份資料夾：' + backupFolder_().getUrl());
  Logger.log('下一步：部署 → 新增部署作業 → 網頁應用程式（請看 README）');
}

/* ---------- 工具 ---------- */
function ss_() { return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID')); }
function sheet_(k) { return ss_().getSheetByName(SHEETS[k].name); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function yes_(v) { return v === true || v === 'TRUE' || v === 'true'; }
function rows_(k) {
  const sh = sheet_(k), v = sh.getDataRange().getValues(), h = v.shift();
  return v.map(r => { const o = {}; h.forEach((c, j) => o[c] = r[j] instanceof Date ? r[j].toISOString() : r[j]); return o; });
}
// 讀表頭；缺少的欄位補在最後面（舊資料表升級用）
function head_(sh, cols) {
  const n = Math.max(1, sh.getLastColumn());
  const h = sh.getRange(1, 1, 1, n).getValues()[0].map(String).filter(Boolean);
  const miss = (cols || []).filter(c => h.indexOf(c) < 0);
  if (miss.length) { sh.getRange(1, h.length + 1, 1, miss.length).setValues([miss]); return h.concat(miss); }
  return h;
}
function col_(sh, name) {
  const i = head_(sh).indexOf(name);
  if (i < 0) throw new Error('資料表少了欄位：' + name + '，請重新執行 setup');
  return i + 1;
}
function imgFolder_() {
  const P = PropertiesService.getScriptProperties(), id = P.getProperty('IMG_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = DriveApp.createFolder('人脈廣場圖片');
  P.setProperty('IMG_FOLDER', f.getId());
  return f;
}
// 網站送來的 data:image/...;base64 存成雲端硬碟檔案，回傳可嵌入的圖片網址
function saveImg_(dataUrl, name) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return '';
  if (m[2].length > 1400000) throw new Error('圖片太大，請換一張小一點的照片');
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], name + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1]));
  const file = imgFolder_().createFile(blob); // 先不公開，核准上架後才開放檢視
  return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1200';
}
const okUrl_ = u => typeof u === 'string' && u.length <= 400 && /^https?:\/\/[^\s"'<>]+$/i.test(u);
function arr_(s) { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function cleanLinks_(s) {
  return arr_(s).filter(l => l && okUrl_(l.url)).slice(0, 5).map(l => ({ label: String(l.label || '').trim().slice(0, 20), url: l.url }));
}
function cleanWorks_(s, base) {
  return arr_(s).filter(w => w && String(w.title || '').trim()).slice(0, 6).map((w, i) => ({
    title: String(w.title).trim().slice(0, 30), desc: String(w.desc || '').trim().slice(0, 120),
    img: saveImg_(w.img, base + '-作品' + (i + 1)), url: okUrl_(w.url) ? w.url : ''
  }));
}
// 試算表公式注入防護：= + - @ 開頭的內容加上 ' 當成純文字
function cell_(v) { return typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v; }
// 每日計數（超過上限回傳 false）；順便清掉前幾天的計數
function under_(key, max, add) {
  const P = PropertiesService.getScriptProperties(), day = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd');
  const k = 'cnt_' + key + '_' + day, n = Number(P.getProperty(k) || 0) + (add || 1);
  if (n > max) return false;
  P.setProperty(k, String(n));
  if (Math.random() < .05) P.getKeys().forEach(x => { if (/^cnt_/.test(x) && x.slice(-8) !== day) P.deleteProperty(x); });
  return true;
}
function contactKey_(d) {
  const raw = [d.phone, d.line_id, d.email, d.contact].map(x => String(x || '').toLowerCase().replace(/[^0-9a-z@._]/g, '')).filter(Boolean).join('|');
  if (!raw) return '';
  return 'c_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw));
}
const imgIds_ = m => [m.photo].concat(arr_(m.works).map(w => w && w.img)).map(u => (/[?&]id=([\w-]+)/.exec(String(u || '')) || [])[1]).filter(Boolean);
function shareImgs_(m, on) {
  imgIds_(m).forEach(id => { try { DriveApp.getFileById(id).setSharing(on ? DriveApp.Access.ANYONE_WITH_LINK : DriveApp.Access.PRIVATE, DriveApp.Permission.VIEW); } catch (e) { } });
}
function trashImgs_(m) { imgIds_(m).forEach(id => { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { } }); }
// 核准上架（不論在後台按或直接在試算表勾）→ 圖片公開；下架或不通過 → 圖片改回不公開
function syncImgs_() {
  const sh = sheet_('member'), h = head_(sh, SHEETS.member.cols), v = sh.getDataRange().getValues();
  const ia = h.indexOf('approved'), ib = h.indexOf('active'), ip = h.indexOf('img_public');
  for (let r = 1; r < v.length; r++) {
    const want = yes_(v[r][ia]) && yes_(v[r][ib]), now = v[r][ip];
    if (now !== '' && yes_(now) === want) continue;
    const m = {}; h.forEach((c, j) => m[c] = v[r][j]);
    if (imgIds_(m).length) shareImgs_(m, want);
    sh.getRange(r + 1, ip + 1).setValue(want);
  }
}
function backupFolder_() {
  const P = PropertiesService.getScriptProperties(), id = P.getProperty('BACKUP_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { } }
  const f = DriveApp.createFolder('人脈廣場備份');
  P.setProperty('BACKUP_FOLDER', f.getId());
  return f;
}
// 每週自動執行；也可以在編輯器選 backupNow 手動備份
function weeklyBackup() {
  const folder = backupFolder_(), name = '人脈廣場資料庫備份 ' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HHmm');
  DriveApp.getFileById(PropertiesService.getScriptProperties().getProperty('SHEET_ID')).makeCopy(name, folder);
  const files = []; const it = folder.getFiles(); while (it.hasNext()) files.push(it.next());
  files.sort((a, b) => b.getDateCreated() - a.getDateCreated()).slice(12).forEach(f => f.setTrashed(true));
  Logger.log('已備份：' + name);
}
function backupNow() { weeklyBackup(); }
function findRow_(k, id) {
  const sh = sheet_(k), ids = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return { sh: sh, row: i + 2 };
  throw new Error('找不到資料：' + id);
}
function cleanAvatar_(s) {
  // 只保留白名單欄位，顏色必須是 #RRGGBB
  let a = {}; try { a = JSON.parse(s || '{}'); } catch (e) { }
  const ok = /^#[0-9a-f]{6}$/i, o = {};
  o.g = a.g === 'f' ? 'f' : 'm';
  ['hair', 'top', 'bottom'].forEach(k => { if (/^[a-z]{2,10}$/.test(a[k] || '')) o[k] = a[k]; });
  ['skin', 'hairColor', 'topColor', 'bottomColor'].forEach(k => { if (ok.test(a[k] || '')) o[k] = a[k]; });
  return JSON.stringify(o);
}
function adminUrl_() { return PropertiesService.getScriptProperties().getProperty('ADMIN_URL') || ss_().getUrl(); }
function notify_(subject, body) {
  if (!under_('mail', LIMIT.mailPerDay)) return; // Gmail 每天可寄信數有限，超過就不寄
  try { MailApp.sendEmail(OWNER, subject, body + '\n\n打開私人後台：' + adminUrl_() + '\n資料表：' + ss_().getUrl()); } catch (e) { }
}

/* ---------- 網站送出 ---------- */
function doPost(e) {
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (d.website) return json_({ ok: true }); // 機器人陷阱
    const cache = CacheService.getScriptCache(), n = Number(cache.get('rl') || 0);
    if (n > 60) return json_({ ok: false, error: '目前送出太頻繁，請稍後再試' });
    cache.put('rl', String(n + 1), 600);

    const kind = d.kind === 'join' ? 'member' : d.kind;
    if (!SHEETS[kind]) throw new Error('未知的表單類型');
    const busy = '今天的申請量已達上限，請明天再試，或直接聯絡 Ryan';
    const ck = contactKey_(d), cc = ck && Number(cache.get(ck) || 0);
    if (ck && cc >= LIMIT.perContactPerDay) return json_({ ok: false, error: '同一個聯絡方式今天已送出多次，Ryan 收到後會聯絡你' });
    const imgs = kind === 'member' ? [d.photo].concat(arr_(d.works).map(w => w && w.img)).filter(x => /^data:image/.test(String(x || ''))).length : 0;
    if (imgs > 7) throw new Error('圖片太多了');
    if (!under_('all', LIMIT.allPerDay)) return json_({ ok: false, error: busy });
    if (kind === 'member' && !under_('join', LIMIT.joinPerDay)) return json_({ ok: false, error: busy });
    if (imgs && !under_('img', LIMIT.imgPerDay, imgs)) return json_({ ok: false, error: '今天上傳的圖片已達上限，請先不放圖片送出，之後再補' });
    if (ck) cache.put(ck, String(cc + 1), 21600);
    const v = k => String(d[k] == null ? '' : d[k]).trim().slice(0, 600);
    REQUIRED[kind].forEach(k => { if (!v(k)) throw new Error('請填寫所有必填欄位'); });

    const rec = { id: kind[0] + Utilities.getUuid().slice(0, 8), created_at: new Date(), note: '' };
    if (kind === 'member') {
      if (v('consent') !== 'yes') throw new Error('請勾選同意公開');
      if (!v('phone') && !v('line_id') && !v('email')) throw new Error('聯絡方式請至少留一項');
      SHEETS.member.cols.forEach(c => { if (rec[c] === undefined) rec[c] = v(c); });
      rec.avatar = cleanAvatar_(d.avatar);
      if (!okUrl_(rec.profile_url)) rec.profile_url = '';
      const base = rec.name.replace(/[\\/:*?"<>|]/g, '') + '-' + rec.id;
      rec.photo = saveImg_(d.photo, base + '-照片');
      rec.links = JSON.stringify(cleanLinks_(d.links));
      rec.works = JSON.stringify(cleanWorks_(d.works, base));
      rec.approved = false; rec.active = true; rec.img_public = false;
    } else {
      SHEETS[kind].cols.forEach(c => { if (rec[c] === undefined) rec[c] = v(c); });
      rec.status = '新需求';
    }
    const lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      const sh = sheet_(kind), h = head_(sh, SHEETS[kind].cols);
      sh.appendRow(h.map(c => rec[c] === undefined ? '' : cell_(rec[c])));
      if (kind === 'member') {
        const r = sh.getLastRow();
        sh.getRange(r, h.indexOf('approved') + 1).insertCheckboxes().setValue(false);
        sh.getRange(r, h.indexOf('active') + 1).insertCheckboxes().setValue(true);
      }
    } finally { lock.releaseLock(); }
    CacheService.getScriptCache().remove('public');

    if (kind === 'member') notify_('【人脈廣場】新的加入申請：' + rec.name + '(' + rec.industry + ')', rec.name + ' 申請加入。\n想認識：' + rec.looking_for +
      '\n一頁式介紹：' + (rec.photo ? '有照片' : '沒有照片') + '、' + JSON.parse(rec.links).length + ' 個連結、' + JSON.parse(rec.works).length + ' 項作品');
    if (kind === 'match') notify_('【人脈廣場】' + rec.requester + ' 想認識 ' + rec.target_name, '原因：' + rec.why + '\n聯絡方式：' + rec.contact);
    if (kind === 'need') notify_('【人脈廣場】有人在找「' + rec.need + '」', rec.requester + ':' + rec.detail + '\n地區：' + rec.area + ' / ' + rec.timeline + '\n聯絡方式：' + rec.contact);
    return json_({ ok: true, id: rec.id });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

/* ---------- 公開 API 與後台入口 ---------- */
function doGet(e) {
  if (e && e.parameter && e.parameter.admin) {
    if (Session.getActiveUser().getEmail() !== OWNER) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;padding:24px">沒有權限。請用管理者的 Google 帳號登入。</p>');
    return HtmlService.createHtmlOutput(adminHtml_())
      .setTitle('人脈廣場後台').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  const cache = CacheService.getScriptCache(), hit = cache.get('public');
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  try { syncImgs_(); } catch (e) { }
  const people = rows_('member').filter(p => yes_(p.approved) && yes_(p.active))
    .map(p => { const o = {}; PUBLIC.forEach(c => o[c] = p[c]); return o; });
  const out = JSON.stringify({ people: people, updated: new Date().toISOString() });
  try { cache.put('public', out, 60); } catch (e) { } // 超過 100 KB 時快取放不下，直接回傳
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- 後台用（每次都驗證身分）---------- */
function guard_() { if (Session.getActiveUser().getEmail() !== OWNER) throw new Error('沒有權限'); }
function adminData() {
  guard_();
  const members = rows_('member');
  return { members: members, matches: rows_('match'), needs: rows_('need'), industries: members.filter(m => yes_(m.approved) && yes_(m.active)).map(m => m.industry) };
}
function adminSetMember(id, patch) {
  guard_();
  const f = findRow_('member', id);
  ['approved', 'active'].forEach(k => { if (patch && k in patch) f.sh.getRange(f.row, col_(f.sh, k)).setValue(!!patch[k]); });
  if (patch && patch.active === false) {
    const h = head_(f.sh), row = f.sh.getRange(f.row, 1, 1, h.length).getValues()[0], m = {};
    h.forEach((c, j) => m[c] = row[j]); trashImgs_(m); // 不通過：刪除他上傳的圖片
  }
  try { syncImgs_(); } catch (e) { }
  CacheService.getScriptCache().remove('public');
  return true;
}
function adminSetStatus(kind, id, status) {
  guard_();
  if (!STATUS[kind] || STATUS[kind].indexOf(status) < 0) throw new Error('狀態不正確');
  const f = findRow_(kind, id); f.sh.getRange(f.row, col_(f.sh, 'status')).setValue(status);
  return true;
}
function adminSetNote(kind, id, note) {
  guard_();
  if (!SHEETS[kind]) throw new Error('類型不正確');
  const f = findRow_(kind, id); f.sh.getRange(f.row, col_(f.sh, 'note')).setValue(cell_(String(note || '').slice(0, 500)));
  return true;
}

function adminHtml_() {
  const boot = `const run = (fn, ...a) => new Promise((res, rej) => google.script.run.withSuccessHandler(res).withFailureHandler(rej)[fn](...a));
PlazaAdmin.mount(document.getElementById('app'), {
  mode: 'live', siteUrl: ${JSON.stringify(PAGES)},
  extraTools: '<a class="btn red sm" href="${PAGES}">打開廣場</a>',
  load: () => run('adminData'),
  setMember: (id, p) => run('adminSetMember', id, p),
  setStatus: (k, id, s) => run('adminSetStatus', k, id, s),
  setNote: (k, id, n) => run('adminSetNote', k, id, n)
});`;
  const js = t => t.replace(/<\/script/gi, '<\\/script');
  return '<!DOCTYPE html><html><head><base target="_blank">' +
    '<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@600;900&display=swap" rel="stylesheet">' +
    '<style>' + ADMIN_ASSETS.css + '</style></head><body><div id="app">載入中…</div>' +
    '<script>' + js(ADMIN_ASSETS.avatar) + '</script><script>' + js(ADMIN_ASSETS.ui) + '</script><script>' + js(boot) + '</script></body></html>';
}

/* ===== 以下由 build.py 自動產生（來源：admin.css、avatar.js、admin-ui.js），請勿手動修改 ===== */
const ADMIN_ASSETS = {"css": ":root{--ink:#1d2433;--paper:#f6f1e7;--card:#fffdf8;--mute:#6a6f7b;--line:rgba(29,36,51,.12);--red:#c8352b;--red-d:#9e2a21;--jade:#2f6f5e;--gold:#d9a441;\n  --serif:\"Noto Serif TC\",serif;--sans:\"Noto Sans TC\",\"PingFang TC\",\"Microsoft JhengHei\",system-ui,sans-serif}\n*{box-sizing:border-box}\nbody{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);line-height:1.6;-webkit-font-smoothing:antialiased}\nbutton,input,select,textarea{font:inherit;color:inherit}\n:focus-visible{outline:3px solid var(--gold);outline-offset:2px}\n#app{max-width:1080px;margin:0 auto;padding:16px 16px 48px}\n.ad-top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:6px 0 14px}\n.brand{display:flex;gap:12px;align-items:center}\n.brand b{display:block;font-family:var(--serif);font-size:22px}\n.brand small{color:var(--mute);font-size:12.5px}\n.seal{width:44px;height:44px;border-radius:10px;background:var(--red);color:#fff4e2;font-family:var(--serif);font-weight:900;font-size:16px;line-height:1.05;display:grid;place-items:center;text-align:center;transform:rotate(-4deg)}\n.ad-tools{display:flex;gap:8px;flex-wrap:wrap}\n.btn{border:0;border-radius:999px;padding:9px 16px;font-weight:700;cursor:pointer;white-space:nowrap;text-decoration:none;display:inline-block}\n.btn.sm{padding:6px 13px;font-size:13.5px}\n.btn.red{background:var(--red);color:#fff}.btn.red:hover{background:var(--red-d)}\n.btn.ghost{background:var(--card);box-shadow:inset 0 0 0 1.5px var(--line)}.btn.ghost:hover{box-shadow:inset 0 0 0 1.5px var(--ink)}\n.ad-banner{background:#fff3d6;border:1px solid #f0d9a0;color:#6b4e12;border-radius:14px;padding:10px 14px;font-size:13.5px;margin-bottom:14px}\n.ad-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}\n.ad-stat{border:1px solid var(--line);background:var(--card);border-radius:18px;padding:14px 16px;text-align:left;cursor:pointer}\n.ad-stat b{display:block;font-family:var(--serif);font-size:30px;line-height:1.1;color:var(--red)}\n.ad-stat span{font-size:13px;color:var(--mute)}\n@media(max-width:640px){.ad-stats{grid-template-columns:repeat(2,1fr)}}\n.ad-tabs{display:flex;gap:4px;margin:18px 0 10px;overflow-x:auto;border-bottom:1px solid var(--line)}\n.ad-tabs button{border:0;background:none;padding:10px 14px;font-weight:700;color:var(--mute);cursor:pointer;border-bottom:3px solid transparent;white-space:nowrap}\n.ad-tabs button[aria-selected=\"true\"]{color:var(--ink);border-bottom-color:var(--red)}\n.ad-tabs i{font-style:normal;font-size:12px;background:var(--line);border-radius:99px;padding:0 7px;margin-left:6px}\n.ad-search input{width:100%;border:1.5px solid var(--line);background:var(--card);border-radius:14px;padding:10px 14px;font-size:15px}\n.ad-list{margin-top:12px}\n.ad-empty{color:var(--mute);text-align:center;padding:36px 0}\n.ad-tip{font-size:13.5px;color:var(--mute);margin:0 0 10px}\n.ad-card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px 16px;margin-bottom:10px}\n.ad-card.done{opacity:.6}\n.ad-card.mem{display:grid;grid-template-columns:86px 1fr;gap:14px}\n.ad-por{width:86px;height:108px;border-radius:14px;background:radial-gradient(circle at 50% 30%,#fbf3e6,#e9dcc6);overflow:hidden;display:grid;place-items:end center}\n.ad-por svg{width:80px;height:140px;margin-bottom:-26px}\n.ad-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}\n.ad-name{font-size:17px}\n.ad-time{margin-left:auto;font-size:12px}\n.muted{color:var(--mute);font-size:13.5px}\n.tagx{font-size:12px;font-weight:700;background:#f1ebe0;border-radius:99px;padding:1px 9px}\n.hl{color:var(--red)}\n.ad-card p{margin:6px 0}\n.ad-card dl{display:grid;grid-template-columns:72px 1fr;gap:3px 10px;margin:8px 0;font-size:14px}\n.ad-card dt{color:var(--mute);font-size:12.5px;padding-top:2px}\n.ad-card dd{margin:0}\n.ad-note{width:100%;border:1.5px dashed var(--line);background:transparent;border-radius:10px;padding:7px 10px;font-size:13.5px;resize:vertical;transition:border-color .3s}\n.ad-note.saved{border-color:var(--jade)}\n.ad-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}\n.ad-sel{border:0;border-radius:99px;padding:3px 10px;font-size:13px;font-weight:700;background:#fde4dd;color:var(--red-d);cursor:pointer}\n.ad-sel.st-1{background:#fff1cc;color:#7a5600}.ad-sel.st-2{background:#dceefa;color:#1f5d8a}.ad-sel.st-3{background:#e4e0f7;color:#4a3b8f}.ad-sel.st-4{background:#d9f0e4;color:#21613f}.ad-sel.st-5{background:#ececec;color:#555}\n.gap-h{display:flex;justify-content:space-between;align-items:baseline}\n.gap-h b{font-size:17px}.gap-n{color:var(--red);font-weight:700;font-size:14px}\n.gap-bar{height:6px;background:var(--line);border-radius:6px;margin:6px 0;overflow:hidden}\n.gap-bar i{display:block;height:100%;background:linear-gradient(90deg,var(--gold),var(--red))}\n.gap small{color:var(--mute)}\n@media(max-width:520px){.ad-card.mem{grid-template-columns:1fr}.ad-por{width:100%;height:110px}.ad-card dl{grid-template-columns:1fr}}\n.ad-por.photo img{width:100%;height:100%;object-fit:cover}\n.ad-works{display:flex;flex-wrap:wrap;gap:6px}\n.ad-works span{display:inline-flex;align-items:center;gap:6px;background:#f1ebe0;border-radius:10px;padding:3px 8px 3px 3px;font-size:13px}\n.ad-works img{width:28px;height:28px;border-radius:7px;object-fit:cover}\n", "avatar": "/* 人脈廣場｜人物形象系統\n * Avatar.render(cfg) 回傳 SVG 字串;所有欄位都經過白名單驗證,避免惡意資料注入。 */\n(function (g) {\n  const SKIN = ['#f7d7bf', '#efc19f', '#dfa77f', '#c08560', '#94603f', '#63402b'];\n  const HAIR = [['short', '短髮'], ['side', '旁分'], ['buzz', '平頭'], ['spiky', '抓髮'], ['bob', '鮑伯頭'], ['long', '長髮'], ['ponytail', '馬尾'], ['bun', '包頭']];\n  const HAIR_COLORS = ['#1d1a18', '#3a2a20', '#6a4a30', '#a5743f', '#8b8f97', '#7c2f2c'];\n  const TOPS = [['tee', 'T恤'], ['shirt', '襯衫'], ['polo', 'Polo衫'], ['blazer', '西裝外套'], ['hoodie', '連帽衫'], ['vest', '工作背心']];\n  const BOTTOMS = [['slacks', '西裝褲'], ['jeans', '牛仔褲'], ['cargo', '工作褲'], ['shorts', '短褲'], ['skirt', '裙子']];\n  const COLORS = ['#1f3a5f', '#c8352b', '#2f6f5e', '#d9a441', '#f3efe6', '#34363b', '#6d5aa6', '#4f86c6', '#b0693a', '#e58fa4', '#e0702b', '#5c6b4a'];\n  const HEX = /^#[0-9a-f]{6}$/i;\n  const ids = a => a.map(x => x[0]);\n\n  const DEFAULT = { g: 'm', skin: SKIN[1], hair: 'short', hairColor: HAIR_COLORS[0], top: 'tee', topColor: COLORS[2], bottom: 'jeans', bottomColor: '#3d5a80' };\n\n  function normalize(c) {\n    if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { c = {}; } }\n    c = c || {};\n    const pick = (v, list, d) => list.indexOf(v) >= 0 ? v : d;\n    const col = (v, d) => (typeof v === 'string' && HEX.test(v)) ? v : d;\n    return {\n      g: c.g === 'f' ? 'f' : 'm',\n      skin: col(c.skin, DEFAULT.skin),\n      hair: pick(c.hair, ids(HAIR), c.g === 'f' ? 'bob' : 'short'),\n      hairColor: col(c.hairColor, DEFAULT.hairColor),\n      top: pick(c.top, ids(TOPS), DEFAULT.top),\n      topColor: col(c.topColor, DEFAULT.topColor),\n      bottom: pick(c.bottom, ids(BOTTOMS), DEFAULT.bottom),\n      bottomColor: col(c.bottomColor, DEFAULT.bottomColor)\n    };\n  }\n\n  function shade(hex, amt) {\n    const n = parseInt(hex.slice(1), 16);\n    const f = v => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));\n    return '#' + [n >> 16, (n >> 8) & 255, n & 255].map(f).map(v => v.toString(16).padStart(2, '0')).join('');\n  }\n  const light = hex => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * .3 + ((n >> 8) & 255) * .59 + (n & 255) * .11) > 175; };\n\n  function backHair(h, c) {\n    switch (h) {\n      case 'long': return `<path fill=\"${c}\" d=\"M18 24C17 11 24 8.5 32 8.5S47 11 46 24L48.5 57Q32 61.5 15.5 57Z\"/>`;\n      case 'bob': return `<path fill=\"${c}\" d=\"M17.5 26C17 12 24 9 32 9S47 12 46.5 26L47.5 41Q44 43 41 41V31H23V41Q20 43 16.5 41Z\"/>`;\n      case 'ponytail': return `<path fill=\"${c}\" d=\"M41 14C53 13 55.5 30 51 46C49 37 46.5 29 42 24Z\"/>`;\n      case 'bun': return `<circle cx=\"32\" cy=\"9\" r=\"6.5\" fill=\"${c}\"/>`;\n      default: return '';\n    }\n  }\n  function frontHair(h, c) {\n    switch (h) {\n      case 'side': return `<path fill=\"${c}\" d=\"M19 27C18 14 26 9.5 33 10S46 16 45 26C44 21 41 17.5 36 17C33 20.5 26 21 19 27Z\"/>`;\n      case 'buzz': return `<path fill=\"${c}\" opacity=\".88\" d=\"M19.6 24C20 15 26 12.5 32 12.5S44 15 44.4 24C39 19.5 25 19.5 19.6 24Z\"/>`;\n      case 'spiky': return `<path fill=\"${c}\" d=\"M19 26L17.5 17L22 18L22.5 11L27 14L30 7.5L33.5 13L37.5 8.5L39 14L43.5 11.5L42.5 18L46.5 17.5L45 26C41 19 23 19 19 26Z\"/>`;\n      case 'bob': case 'long': return `<path fill=\"${c}\" d=\"M19 26C19 13.5 25 10.5 32 10.5S45 13.5 45 26C42 20 37 17.5 31 20.5C27 18.5 22 20 19 26Z\"/>`;\n      case 'ponytail': case 'bun': return `<path fill=\"${c}\" d=\"M19 26C18.5 14 25 10.5 32 10.5S45.5 14 45 26C41 19.5 35 18 29 19.5C25 20 21 22 19 26Z\"/>`;\n      default: return `<path fill=\"${c}\" d=\"M19 27C18 15 25 10.5 32 10.5S46 15 45 27C43 21 40 18.5 35 18C30 18 24 19 19 27Z\"/>`;\n    }\n  }\n\n  function render(cfg, opt) {\n    const c = normalize(cfg), f = c.g === 'f';\n    const sk = c.skin, hc = c.hairColor, tc = c.topColor, bc = c.bottomColor;\n    const td = shade(tc, -.28), bd = shade(bc, -.25), white = '#f6f3ec';\n    const longSleeve = ['shirt', 'blazer', 'hoodie'].indexOf(c.top) >= 0;\n    const vest = c.top === 'vest', baseTop = vest ? '#e9e5dc' : tc;\n    const ax = f ? 15 : 13, axr = f ? 42 : 44;\n    // 腿\n    const legSkin = c.bottom === 'shorts' || c.bottom === 'skirt';\n    const leg = (x) => {\n      let s = `<rect x=\"${x}\" y=\"71\" width=\"7.5\" height=\"32\" rx=\"3.5\" fill=\"${legSkin ? sk : bc}\"/>`;\n      if (c.bottom === 'shorts') s += `<rect x=\"${x - .5}\" y=\"70\" width=\"8.5\" height=\"15\" rx=\"2\" fill=\"${bc}\"/>`;\n      if (c.bottom === 'jeans') s += `<path d=\"M${x + 5.5} 74V101\" stroke=\"${shade(bc, .25)}\" stroke-width=\".8\"/>`;\n      if (c.bottom === 'cargo') s += `<rect x=\"${x + .5}\" y=\"83\" width=\"6.5\" height=\"6\" rx=\"1\" fill=\"${bd}\"/>`;\n      return s + `<ellipse cx=\"${x + 3.6}\" cy=\"104\" rx=\"5.4\" ry=\"2.9\" fill=\"#26211e\"/>`;\n    };\n    // 手\n    const arm = (x) => {\n      const sleeve = longSleeve ? `<rect x=\"${x}\" y=\"41\" width=\"7\" height=\"25\" rx=\"3.5\" fill=\"${baseTop}\"/>`\n        : `<rect x=\"${x}\" y=\"41\" width=\"7\" height=\"25\" rx=\"3.5\" fill=\"${sk}\"/><rect x=\"${x - .4}\" y=\"40.5\" width=\"7.8\" height=\"11\" rx=\"3.5\" fill=\"${baseTop}\"/>`;\n      return sleeve + `<circle cx=\"${x + 3.5}\" cy=\"67.5\" r=\"3.4\" fill=\"${sk}\"/>`;\n    };\n    const torso = f\n      ? 'M20 44Q20 40 24 39H40Q44 40 44 44L42.5 56Q41 62 43 71H21Q23 62 21.5 56Z'\n      : 'M18 44Q18 40 23 39H41Q46 40 46 44L44.5 71H19.5Z';\n    let top = `<path d=\"${torso}\" fill=\"${baseTop}\"/>`;\n    switch (c.top) {\n      case 'tee': top += `<path d=\"M28 39Q32 43.5 36 39\" fill=\"${sk}\"/>`; break;\n      case 'shirt': top += `<path d=\"M28 39Q32 42 36 39\" fill=\"${sk}\"/><path d=\"M26 38.5L32 46L28.5 49Z M38 38.5L32 46L35.5 49Z\" fill=\"${light(tc) ? shade(tc, -.12) : white}\"/><path d=\"M32 46V70\" stroke=\"${td}\" stroke-width=\".7\"/><circle cx=\"32\" cy=\"54\" r=\".8\" fill=\"${td}\"/><circle cx=\"32\" cy=\"62\" r=\".8\" fill=\"${td}\"/>`; break;\n      case 'polo': top += `<path d=\"M28 39Q32 42 36 39\" fill=\"${sk}\"/><path d=\"M26.5 38.5L32 43.5L29 46Z M37.5 38.5L32 43.5L35 46Z\" fill=\"${td}\"/><path d=\"M32 43V50\" stroke=\"${td}\" stroke-width=\".9\"/>`; break;\n      case 'blazer': top += `<path d=\"M27 39L32 53L37 39Z\" fill=\"${white}\"/>` + (f ? '' : `<path d=\"M31 42H33L34.2 52L32 55L29.8 52Z\" fill=\"#b8322a\"/>`) + `<path d=\"M26.5 39L32 53L28.5 55L24 44Z M37.5 39L32 53L35.5 55L40 44Z\" fill=\"${td}\"/><circle cx=\"33.5\" cy=\"62\" r=\"1\" fill=\"${td}\"/>`; break;\n      case 'hoodie': top += `<path d=\"M23 41Q32 49 41 41Q38 36.5 32 36.5T23 41Z\" fill=\"${td}\"/><path d=\"M29.5 44V51M34.5 44V51\" stroke=\"${white}\" stroke-width=\".8\"/><path d=\"M24.5 60H39.5L38 68H26Z\" fill=\"${td}\"/>`; break;\n      case 'vest': top += `<path d=\"M28 39Q32 43 36 39\" fill=\"${sk}\"/><path d=\"${f ? 'M20.5 43L27 39L32 50L37 39L43.5 43L42.5 56Q41 62 43 71H21Q23 62 21.5 56Z' : 'M18.5 43L27 39L32 50L37 39L45.5 43L44.5 71H19.5Z'}\" fill=\"${tc}\"/><rect x=\"${f ? 21.5 : 19.5}\" y=\"59\" width=\"9\" height=\"2.6\" fill=\"#f3d54a\"/><rect x=\"${f ? 33.5 : 34.5}\" y=\"59\" width=\"9\" height=\"2.6\" fill=\"#f3d54a\"/>`; break;\n    }\n    const hips = legSkin ? '' : `<rect x=\"${f ? 21 : 20}\" y=\"67\" width=\"${f ? 22 : 24}\" height=\"9\" rx=\"2\" fill=\"${bc}\"/><rect x=\"${f ? 21 : 20}\" y=\"67\" width=\"${f ? 22 : 24}\" height=\"2\" fill=\"${bd}\"/>`;\n    const skirt = c.bottom === 'skirt' ? `<path d=\"M21 68H43L46.5 88Q32 91 17.5 88Z\" fill=\"${bc}\"/><path d=\"M21 68H43V70.5H21Z\" fill=\"${bd}\"/>` : '';\n    const shortsTop = c.bottom === 'shorts' ? `<rect x=\"${f ? 21 : 20}\" y=\"67\" width=\"${f ? 22 : 24}\" height=\"8\" rx=\"2\" fill=\"${bc}\"/>` : '';\n\n    const head = `<rect x=\"28\" y=\"34\" width=\"8\" height=\"7\" fill=\"${shade(sk, -.08)}\"/>` +\n      `<circle cx=\"19.6\" cy=\"27.5\" r=\"2.6\" fill=\"${sk}\"/><circle cx=\"44.4\" cy=\"27.5\" r=\"2.6\" fill=\"${sk}\"/>` +\n      `<circle cx=\"32\" cy=\"26\" r=\"12.6\" fill=\"${sk}\"/>` +\n      `<path d=\"M25.5 23.6Q27.5 22.6 29.5 23.4M34.5 23.4Q36.5 22.6 38.5 23.6\" stroke=\"${shade(hc, -.1)}\" stroke-width=\"1\" fill=\"none\" stroke-linecap=\"round\"/>` +\n      `<circle cx=\"27.6\" cy=\"27.8\" r=\"1.45\" fill=\"#2a211c\"/><circle cx=\"36.4\" cy=\"27.8\" r=\"1.45\" fill=\"#2a211c\"/>` +\n      `<circle cx=\"25\" cy=\"31.3\" r=\"2\" fill=\"#ef8e83\" opacity=\".28\"/><circle cx=\"39\" cy=\"31.3\" r=\"2\" fill=\"#ef8e83\" opacity=\".28\"/>` +\n      `<path d=\"M29.6 32.4Q32 34.4 34.4 32.4\" stroke=\"#7a3d33\" stroke-width=\"1\" fill=\"none\" stroke-linecap=\"round\"/>` +\n      (f ? `<path d=\"M26 26.6L25 25.6M38 26.6L39 25.6\" stroke=\"#2a211c\" stroke-width=\".7\"/>` : '');\n\n    const cls = (opt && opt.cls) || '';\n    return `<svg class=\"avsvg ${cls}\" viewBox=\"0 0 64 110\" xmlns=\"http://www.w3.org/2000/svg\" aria-hidden=\"true\">` +\n      `<g class=\"bd\">${backHair(c.hair, hc)}` +\n      `<g class=\"leg leg-l\">${leg(24.2)}</g><g class=\"leg leg-r\">${leg(32.3)}</g>` +\n      hips + shortsTop + skirt +\n      `<g class=\"arm arm-l\">${arm(ax)}</g><g class=\"arm arm-r\">${arm(axr)}</g>` +\n      top + head + frontHair(c.hair, hc) + `</g></svg>`;\n  }\n\n  // 依 id 產生穩定的隨機形象(給沒設定形象的人)\n  function hash(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }\n  const IND_TOP = { 水電: 'vest', 消防: 'vest', 清潔: 'vest', 汽車: 'vest', 建築: 'shirt', 律師: 'blazer', 會計: 'shirt', 保險: 'blazer', 行銷: 'hoodie', 資訊: 'hoodie', 攝影: 'tee', 室內設計: 'shirt', 餐飲: 'tee', 旅宿: 'polo', 營養: 'polo' };\n  const IND_BOTTOM = { 水電: 'cargo', 消防: 'cargo', 清潔: 'cargo', 汽車: 'cargo', 律師: 'slacks', 會計: 'slacks', 保險: 'slacks', 建築: 'slacks' };\n  function randomFor(id, gender, industry) {\n    let h = hash(id); const r = n => { h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; return h % n; };\n    const gg = gender === 'f' ? 'f' : gender === 'm' ? 'm' : (r(2) ? 'f' : 'm');\n    const hairs = gg === 'f' ? ['bob', 'long', 'ponytail', 'bun', 'short'] : ['short', 'side', 'buzz', 'spiky', 'side'];\n    let bottom = IND_BOTTOM[industry] || ['slacks', 'jeans', 'jeans', 'slacks'][r(4)];\n    if (gg === 'f' && bottom === 'slacks' && r(2)) bottom = 'skirt';\n    const top = IND_TOP[industry] || TOPS[r(TOPS.length)][0];\n    const topColor = top === 'vest' ? ['#e0702b', '#2f6f5e', '#1f3a5f', '#c8352b'][r(4)] : COLORS[r(COLORS.length)];\n    return normalize({ g: gg, skin: SKIN[r(4)], hair: hairs[r(hairs.length)], hairColor: HAIR_COLORS[r(4)], top, topColor, bottom, bottomColor: ['#2c2f36', '#3d5a80', '#4a4a3f', '#5c4b3b', '#1f3a5f'][r(5)] });\n  }\n\n  const PRESETS = [\n    { name: '商務男', g: 'm', skin: SKIN[1], hair: 'side', hairColor: '#1d1a18', top: 'blazer', topColor: '#1f3a5f', bottom: 'slacks', bottomColor: '#2c2f36' },\n    { name: '商務女', g: 'f', skin: SKIN[0], hair: 'bob', hairColor: '#3a2a20', top: 'blazer', topColor: '#34363b', bottom: 'skirt', bottomColor: '#34363b' },\n    { name: '休閒男', g: 'm', skin: SKIN[2], hair: 'short', hairColor: '#1d1a18', top: 'tee', topColor: '#2f6f5e', bottom: 'jeans', bottomColor: '#3d5a80' },\n    { name: '休閒女', g: 'f', skin: SKIN[1], hair: 'ponytail', hairColor: '#6a4a30', top: 'hoodie', topColor: '#e58fa4', bottom: 'jeans', bottomColor: '#3d5a80' },\n    { name: '職人', g: 'm', skin: SKIN[3], hair: 'buzz', hairColor: '#1d1a18', top: 'vest', topColor: '#e0702b', bottom: 'cargo', bottomColor: '#4a4a3f' },\n    { name: '文青', g: 'f', skin: SKIN[0], hair: 'long', hairColor: '#1d1a18', top: 'shirt', topColor: '#f3efe6', bottom: 'slacks', bottomColor: '#b0693a' }\n  ].map(p => Object.assign(normalize(p), { name: p.name }));\n\n  g.Avatar = { SKIN, HAIR, HAIR_COLORS, TOPS, BOTTOMS, COLORS, PRESETS, normalize, render, randomFor };\n})(window);\n", "ui": "/* 人脈廣場｜管理後台介面（Demo 後台與 Apps Script 私人後台共用） */\n(function (g) {\n  const esc = s => String(s == null ? '' : s).replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));\n  const STATUS = {\n    match: ['新需求', '已聯絡', '已介紹', '洽談中', '成交', '不處理'],\n    need: ['新需求', '尋找中', '已找到廠商', '已介紹', '不處理']\n  };\n  const DONE = ['成交', '不處理', '已介紹'];\n  const fmt = d => { if (!d) return ''; const t = new Date(d); return isNaN(t) ? String(d) : `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };\n  const yes = v => v === true || v === 'TRUE' || v === 'true';\n\n  function mount(root, ad) {\n    let data = { members: [], matches: [], needs: [], industries: [] }, tab = 'join', q = '';\n    root.innerHTML = `<header class=\"ad-top\"><div class=\"brand\"><span class=\"seal\">人<br>脈</span><div><b>人脈廣場後台</b><small>${ad.mode === 'demo' ? 'Demo 模式 · 只顯示這台瀏覽器的測試資料' : '私人後台 · 只有你登入的 Google 帳號看得到'}</small></div></div>\n      <div class=\"ad-tools\">${ad.extraTools || ''}<button class=\"btn ghost sm\" id=\"adReload\">重新整理</button></div></header>\n      ${ad.banner ? `<div class=\"ad-banner\">${ad.banner}</div>` : ''}\n      <section class=\"ad-stats\" id=\"adStats\"></section>\n      <nav class=\"ad-tabs\" id=\"adTabs\" role=\"tablist\"></nav>\n      <div class=\"ad-search\"><input id=\"adQ\" type=\"search\" placeholder=\"搜尋姓名、產業、需求、聯絡方式…\"></div>\n      <section id=\"adList\" class=\"ad-list\"><p class=\"ad-empty\">載入中…</p></section>`;\n    const $ = s => root.querySelector(s);\n\n    async function load() {\n      $('#adList').innerHTML = '<p class=\"ad-empty\">載入中…</p>';\n      try { data = await ad.load(); render(); }\n      catch (e) { $('#adList').innerHTML = `<p class=\"ad-empty\">讀取失敗：${esc(e.message || e)}</p>`; }\n    }\n    const pending = () => data.members.filter(m => !yes(m.approved) && yes(m.active));\n    const live = () => data.members.filter(m => yes(m.approved) && yes(m.active));\n    const open = list => list.filter(x => DONE.indexOf(x.status) < 0);\n\n    function gaps() {\n      const have = new Set((data.industries || []).concat(live().map(m => m.industry)));\n      const covered = t => [...have].some(i => t.indexOf(i) >= 0 || i.indexOf(t) >= 0);\n      const m = {};\n      const add = (t, src) => { t = String(t || '').trim(); if (!t || t.length > 14 || covered(t)) return; (m[t] = m[t] || { n: 0, src: [] }).n++; m[t].src.push(src); };\n      data.needs.forEach(n => { if (DONE.indexOf(n.status) < 0) add(n.need, `找廠商：${n.requester}`); });\n      live().concat(pending()).forEach(p => String(p.looking_for || '').split(/[、,，/;；\\s]+/).forEach(t => add(t, `${p.name} 想認識`)));\n      return Object.entries(m).sort((a, b) => b[1].n - a[1].n);\n    }\n\n    function render() {\n      const tabs = [['join', '加入申請', pending().length], ['match', '介紹需求', open(data.matches).length], ['need', '找廠商需求', open(data.needs).length], ['gap', '缺口雷達', gaps().length], ['live', '已上架', live().length]];\n      $('#adStats').innerHTML = tabs.slice(0, 3).concat([tabs[4]]).map(t => `<button class=\"ad-stat\" data-tab=\"${t[0]}\"><b>${t[2]}</b><span>${t[0] === 'live' ? '已上架成員' : '待處理' + t[1]}</span></button>`).join('');\n      $('#adTabs').innerHTML = tabs.map(t => `<button role=\"tab\" aria-selected=\"${tab === t[0]}\" data-tab=\"${t[0]}\">${t[1]}<i>${t[2]}</i></button>`).join('');\n      const match = x => !q || JSON.stringify(x).toLowerCase().indexOf(q) >= 0;\n      const byTime = (a, b) => String(b.created_at).localeCompare(String(a.created_at));\n      let html = '';\n      if (tab === 'join') html = pending().filter(match).sort(byTime).map(memberCard).join('') || empty('目前沒有待審核的加入申請');\n      if (tab === 'live') html = live().filter(match).sort(byTime).map(memberCard).join('') || empty('還沒有已上架的成員');\n      if (tab === 'match') html = data.matches.filter(match).sort(byTime).map(matchCard).join('') || empty('還沒有介紹需求');\n      if (tab === 'need') html = `<p class=\"ad-tip\">訪客找不到的廠商會進到這裡。找到合適的人選後，把加入連結傳給對方，他填完就會出現在「加入申請」。</p>` +\n        (data.needs.filter(match).sort(byTime).map(needCard).join('') || empty('目前沒有找廠商需求'));\n      if (tab === 'gap') { const gp = gaps(); html = `<p class=\"ad-tip\">廣場上還沒有、但有人在找的產業。數字越大，越值得優先邀請。</p>` + (gp.length ? gp.map(([t, v]) => `<div class=\"ad-card gap\"><div class=\"gap-h\"><b>${esc(t)}</b><span class=\"gap-n\">${v.n} 人在找</span></div><div class=\"gap-bar\"><i style=\"width:${Math.min(100, v.n * 20)}%\"></i></div><small>${esc(v.src.slice(0, 4).join('、'))}${v.src.length > 4 ? ' …' : ''}</small></div>`).join('') : empty('目前沒有缺口，所有需求在廣場上都找得到人')); }\n      $('#adList').innerHTML = html;\n    }\n    const empty = t => `<p class=\"ad-empty\">${t}</p>`;\n    const contact = m => [m.phone && `📱 ${esc(m.phone)}`, m.line_id && `LINE ${esc(m.line_id)}`, m.email && `✉️ ${esc(m.email)}`].filter(Boolean).join(' · ') || '<span class=\"muted\">未留聯絡方式</span>';\n    const noteBox = (kind, x) => `<textarea class=\"ad-note\" data-note=\"${kind}\" data-id=\"${esc(x.id)}\" rows=\"1\" placeholder=\"備註（例：已傳 LINE、約週三見面）\">${esc(x.note || '')}</textarea>`;\n\n    const okUrl = u => typeof u === 'string' && /^https?:\\/\\/[^\\s\"'<>]+$/i.test(u);\n    const okImg = u => okUrl(u) || (typeof u === 'string' && /^data:image\\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u));\n    const arr = v => { if (Array.isArray(v)) return v; try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };\n    function extras(m) {\n      const links = arr(m.links).filter(l => l && okUrl(l.url));\n      if (okUrl(m.profile_url)) links.unshift({ label: '介紹連結', url: m.profile_url });\n      const works = arr(m.works).filter(w => w && w.title);\n      if (!links.length && !works.length) return '<dt>一頁式</dt><dd class=\"muted\">沒有填連結或作品</dd>';\n      return (links.length ? `<dt>連結</dt><dd>${links.map(l => `<a href=\"${esc(l.url)}\" target=\"_blank\" rel=\"noopener\">${esc(l.label || l.url)}</a>`).join(' · ')}</dd>` : '') +\n        (works.length ? `<dt>作品</dt><dd><div class=\"ad-works\">${works.map(w => `<span>${okImg(w.img) ? `<img src=\"${esc(w.img)}\" alt=\"\" loading=\"lazy\">` : ''}${esc(w.title)}</span>`).join('')}</div></dd>` : '');\n    }\n    function memberCard(m) {\n      const av = okImg(m.photo) ? `<img src=\"${esc(m.photo)}\" alt=\"${esc(m.name)} 的照片\" loading=\"lazy\">` : g.Avatar ? g.Avatar.render(m.avatar || g.Avatar.randomFor(m.id, null, m.industry)) : '';\n      const isLive = yes(m.approved);\n      return `<article class=\"ad-card mem\"><div class=\"ad-por${okImg(m.photo) ? ' photo' : ''}\">${av}</div><div class=\"ad-body\">\n        <div class=\"ad-row\"><b class=\"ad-name\">${esc(m.name)}</b><span class=\"tagx\">${esc(m.industry)}</span><span class=\"muted\">${esc(m.title)}${m.city ? ' · ' + esc(m.city) : ''}</span><span class=\"muted ad-time\">${fmt(m.created_at)}</span></div>\n        <p>${esc(m.short_intro)}</p>\n        <dl><dt>服務</dt><dd>${esc(m.services)}</dd>${m.can_help_with ? `<dt>可協助</dt><dd>${esc(m.can_help_with)}</dd>` : ''}<dt>想認識</dt><dd>${esc(m.looking_for)}</dd>\n        <dt>私人聯絡</dt><dd>${contact(m)}</dd><dt>來源</dt><dd>${esc(m.source_circle || '—')}</dd>${extras(m)}</dl>\n        ${noteBox('member', m)}\n        <div class=\"ad-acts\">${isLive ? `<a class=\"btn ghost sm\" href=\"${esc((ad.siteUrl || './') + 'profile.html?id=' + encodeURIComponent(m.id))}\" target=\"_blank\" rel=\"noopener\">看一頁式介紹</a><button class=\"btn ghost sm\" data-act=\"hide\" data-id=\"${esc(m.id)}\">下架</button>` : `<button class=\"btn red sm\" data-act=\"approve\" data-id=\"${esc(m.id)}\">核准上架</button><button class=\"btn ghost sm\" data-act=\"reject\" data-id=\"${esc(m.id)}\">不通過</button>`}</div>\n      </div></article>`;\n    }\n    const sel = (kind, x) => `<select class=\"ad-sel st-${STATUS[kind].indexOf(x.status)}\" data-status=\"${kind}\" data-id=\"${esc(x.id)}\">${STATUS[kind].map(s => `<option${s === x.status ? ' selected' : ''}>${s}</option>`).join('')}</select>`;\n    function matchCard(x) {\n      return `<article class=\"ad-card${DONE.indexOf(x.status) >= 0 ? ' done' : ''}\"><div class=\"ad-body\">\n        <div class=\"ad-row\">${sel('match', x)}<b>${esc(x.requester)}</b><span class=\"muted\">想認識</span><b>${esc(x.target_name || '(未指定)')}</b><span class=\"tagx\">${esc(x.target_industry)}</span><span class=\"muted ad-time\">${fmt(x.created_at)}</span></div>\n        <dl><dt>聯絡方式</dt><dd>${esc(x.contact)}</dd><dt>原因</dt><dd>${esc(x.why)}</dd>${x.need ? `<dt>合作需求</dt><dd>${esc(x.need)}</dd>` : ''}<dt>下一步</dt><dd>${esc(x.next_step)}</dd></dl>\n        ${noteBox('match', x)}</div></article>`;\n    }\n    function needCard(x) {\n      const invite = `嗨！我這邊有朋友在找「${x.need}」，想邀請你加入我的人脈廣場，填完資料我就能幫你們牽線：${ad.siteUrl || ''}`;\n      return `<article class=\"ad-card${DONE.indexOf(x.status) >= 0 ? ' done' : ''}\"><div class=\"ad-body\">\n        <div class=\"ad-row\">${sel('need', x)}<b>${esc(x.requester)}</b><span class=\"muted\">在找</span><b class=\"hl\">${esc(x.need)}</b><span class=\"muted ad-time\">${fmt(x.created_at)}</span></div>\n        <dl><dt>需求說明</dt><dd>${esc(x.detail)}</dd><dt>地區/時間</dt><dd>${esc(x.area || '未填')} · ${esc(x.timeline)}</dd><dt>聯絡方式</dt><dd>${esc(x.contact)}</dd></dl>\n        ${noteBox('need', x)}\n        <div class=\"ad-acts\"><button class=\"btn ghost sm\" data-copy=\"${esc(invite)}\">複製邀請廠商的訊息</button></div></div></article>`;\n    }\n\n    async function act(fn, after) {\n      try { await fn(); after && after(); render(); }\n      catch (e) { alert('更新失敗：' + (e.message || e)); load(); }\n    }\n    root.addEventListener('click', e => {\n      const b = e.target.closest('button'); if (!b) return;\n      if (b.dataset.tab) { tab = b.dataset.tab; render(); return; }\n      if (b.id === 'adReload') { load(); return; }\n      if (b.dataset.copy) { navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = '已複製 ✓'; setTimeout(() => b.textContent = '複製邀請廠商的訊息', 1600); }); return; }\n      const m = data.members.find(x => x.id === b.dataset.id);\n      if (b.dataset.act === 'approve') act(() => ad.setMember(m.id, { approved: true, active: true }), () => { m.approved = true; });\n      if (b.dataset.act === 'reject') { if (confirm(`確定不通過「${m.name}」的申請？`)) act(() => ad.setMember(m.id, { active: false }), () => { m.active = false; }); }\n      if (b.dataset.act === 'hide') { if (confirm(`確定把「${m.name}」從廣場下架？`)) act(() => ad.setMember(m.id, { approved: false }), () => { m.approved = false; }); }\n    });\n    root.addEventListener('change', e => {\n      const s = e.target;\n      if (s.dataset.status) { const list = s.dataset.status === 'match' ? data.matches : data.needs, x = list.find(i => i.id === s.dataset.id); act(() => ad.setStatus(s.dataset.status, x.id, s.value), () => { x.status = s.value; }); }\n      if (s.dataset.note) {\n        const list = { member: data.members, match: data.matches, need: data.needs }[s.dataset.note], x = list.find(i => i.id === s.dataset.id);\n        ad.setNote(s.dataset.note, x.id, s.value).then(() => { x.note = s.value; s.classList.add('saved'); setTimeout(() => s.classList.remove('saved'), 1200); }).catch(err => alert('備註儲存失敗：' + (err.message || err)));\n      }\n    });\n    $('#adQ').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); render(); });\n    load();\n    return { reload: load };\n  }\n  g.PlazaAdmin = { mount, STATUS };\n})(window);\n"};
