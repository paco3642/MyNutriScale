"use strict";
/* MyNutriScale — pesée connectée (Bewell BW-SCF5) et suivi nutritionnel.
   Données nutritionnelles : Anses. 2025. Table de composition nutritionnelle des aliments Ciqual. */

const $ = id => document.getElementById(id);
const CATS = {pdj: "Petit-déj.", dej: "Déjeuner", col: "Collation", din: "Dîner"};
const CATS_LONG = {pdj: "Petit-déjeuner", dej: "Déjeuner", col: "Collation", din: "Dîner"};
const NUTRI = ["kcal", "p", "g", "l", "su", "fi", "ags", "sel"];

// =====================================================================
// Stockage local
// =====================================================================
const store = {
  get(k, d){ try { const v = localStorage.getItem("balance." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ localStorage.setItem("balance." + k, JSON.stringify(v)); store.onChange?.(k); }
};
let journal = store.get("journal", []);   // [{id, date, t, cat, items:[{name, grams, kcal, p, g, l, su, fi, ags, sel}]}]
let myFoods = store.get("foods", []);
let recents = store.get("recents", []);
let meal    = store.get("meal", {cat: null, items: []});
let profile = store.get("profile", {sex: "f", age: "", height: "", weight: "", pal: "1.375", goal: ""});

// =====================================================================
// Utilitaires
// =====================================================================
const toHex = b => Array.from(b, x => x.toString(16).padStart(2, "0").toUpperCase()).join(" ");
const fromHex = s => {
  const c = s.replace(/0x/gi, "").replace(/[^0-9a-f]/gi, "");
  if (c.length % 2) throw new Error("Nombre de chiffres hexadécimaux impair");
  return new Uint8Array(c.match(/../g)?.map(h => parseInt(h, 16)) ?? []);
};
const shortUuid = u => /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/.test(u) ? u.slice(4, 8) : u;
const asciiOf = b => b.length && Array.from(b).every(x => (x >= 32 && x < 127) || x === 10 || x === 13) ? String.fromCharCode(...b).trim() : null;
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const nf = (v, d = 0) => v == null || !Number.isFinite(+v) ? "—" : Number(v).toLocaleString("fr-FR", {minimumFractionDigits: d, maximumFractionDigits: d});
const fmtW = g => nf(g, Math.abs(g % 1) > 1e-9 ? 1 : 0);
const norm = s => s.toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9%]+/g, " ").trim();
const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseDate = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const longDate = s => parseDate(s).toLocaleDateString("fr-FR", {weekday: "long", day: "numeric", month: "long", year: "numeric"});
const num = v => { const x = parseFloat(String(v ?? "").replace(",", ".")); return Number.isFinite(x) ? x : null; };
const icon = id => `<svg><use href="#i-${id}"/></svg>`;
let toastTimer;
function toast(msg){
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}
function download(name, text, type){
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

// =====================================================================
// Nutrition
// =====================================================================
function forGrams(f, grams){
  const o = {};
  for (const k of NUTRI) o[k] = (f[k] || 0) * grams / 100;
  return o;
}
function sum(items){
  const t = {grams: 0}; for (const k of NUTRI) t[k] = 0;
  for (const it of items) { const n = forGrams(it, it.grams); for (const k of NUTRI) t[k] += n[k]; t.grams += it.grams; }
  return t;
}
function needs(){
  const w = num(profile.weight), h = num(profile.height), a = num(profile.age), pal = num(profile.pal) || 1.375;
  let bmr = null, tdee = null;
  if (w && h && a) { bmr = 10 * w + 6.25 * h - 5 * a + (profile.sex === "m" ? 5 : -161); tdee = bmr * pal; }   // Mifflin-St Jeor
  const goal = num(profile.goal) || (tdee ? Math.round(tdee / 10) * 10 : 2000);
  return {bmr, tdee, goal, custom: !!num(profile.goal), p: goal * 0.15 / 4, g: goal * 0.50 / 4, l: goal * 0.35 / 9};
}
const nutriCards = n => `<div class="nutri">
  <div class="k"><b>${nf(n.kcal)}</b><span>kcal</span></div>
  <div><b>${nf(n.p, 1)}</b><span><i style="background:var(--s1)"></i>Protéines</span></div>
  <div><b>${nf(n.g, 1)}</b><span><i style="background:var(--s2)"></i>Glucides</span></div>
  <div><b>${nf(n.l, 1)}</b><span><i style="background:var(--s3)"></i>Lipides</span></div></div>`;

// =====================================================================
// Base Ciqual (chargée à part, mise en cache par le service worker)
// =====================================================================
let CIQUAL = [], ciqualReady = false;
async function loadCiqual(){
  $("dbState").textContent = "Chargement de la table Ciqual…";
  try {
    const r = await fetch("ciqual.json"); if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    CIQUAL = d.foods.map(([name, gi, kcal, p, g, l, su, fi, ags, sel]) =>
      ({id: "q:" + name, name, grp: d.groups[gi], kcal, p, g, l, su, fi, ags, sel, src: "ciqual", n: norm(name)}));
    ciqualReady = true;
    $("dbState").textContent = "";
    $("foodSearch").placeholder = `Rechercher parmi ${nf(CIQUAL.length)} aliments`;
    if (document.activeElement === $("foodSearch") || $("foodSearch").value) renderResults();
  } catch (e) {
    $("dbState").textContent = "Impossible de charger la table Ciqual. Vérifie la connexion puis recharge la page.";
  }
}

// =====================================================================
// Décodage de la balance
// =====================================================================
const KNOWN_SERVICES = [0x181d, 0x181b, 0x180a, 0x180f, 0x1800, 0x1801, 0xffe0, 0xfff0, 0xffb0, 0xffc0, 0xffd0, 0xff00, 0xffa0,
  0xfee7, 0xae00, 0x1910, 0xfe59, "6e400001-b5a3-f393-e0a9-e50e24dcca9e"];
// Bewell BW-SCF5 : trame de 7 octets sur FFE1 « 08 07 07 B0 SS PP PP »
// PP PP = poids en g (gros-boutiste) ; SS = 00 quand la pesée est verrouillée (stable), 01 pendant la mesure
// (d'après l'application BewellConnect d'origine).
const BW_SCF5 = {charUuid: "0000ffe1-0000-1000-8000-00805f9b34fb", type: "int", offset: 5, len: 2, le: false, signed: true, div: 1};
let decoder = store.get("decoder", null) || BW_SCF5;
let labels = store.get("labels", []);
const isBW = () => JSON.stringify(decoder) === JSON.stringify(BW_SCF5);

function readInt(b, off, len, le, signed){
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + (le ? b[off + len - 1 - i] : b[off + i]);
  if (signed && v >= 2 ** (8 * len - 1)) v -= 2 ** (8 * len);
  return v;
}
function parseAscii(b){
  const s = asciiOf(b); if (!s) return null;
  const m = s.match(/[-+]?\s*\d+(?:[.,]\d+)?/); if (!m) return null;
  return parseFloat(m[0].replace(/\s/g, "").replace(",", "."));
}
function decodeWith(cfg, uuid, b){
  if (!cfg || cfg.charUuid !== uuid) return null;
  if (cfg.type === "ascii") return parseAscii(b);
  if (b.length < cfg.offset + cfg.len) return null;
  return readInt(b, cfg.offset, cfg.len, cfg.le, cfg.signed) / cfg.div;
}
function decode(uuid, b){
  if (shortUuid(uuid) === "2a9d" && b.length >= 3) {
    const raw = b[1] | (b[2] << 8);
    return (b[0] & 1) ? raw * 0.01 * 453.59237 : raw * 5;
  }
  return decodeWith(decoder, uuid, b);
}
function describe(c){
  if (c.type === "ascii") return "Texte ASCII contenant le nombre";
  return `Octets ${c.offset}–${c.offset + c.len - 1}, ${c.len * 8} bits ${c.le ? "petit-boutiste" : "gros-boutiste"}${c.signed ? " signé" : ""}${c.div > 1 ? ", ÷ " + c.div : ""}`;
}
const tol = g => Math.max(0.6, Math.abs(g) * 0.01);
function findCandidates(){
  if (!labels.length) return [];
  const uuid = labels[labels.length - 1].uuid;
  const L = labels.filter(l => l.uuid === uuid).map(l => ({...l, bytes: fromHex(l.hex)}));
  const minLen = Math.min(...L.map(l => l.bytes.length));
  const fits = c => L.every(l => { const v = decodeWith(c, uuid, l.bytes); return v !== null && Math.abs(v - l.grams) <= tol(l.grams); });
  const out = [], ascii = {charUuid: uuid, type: "ascii"};
  if (fits(ascii)) out.push(ascii);
  for (const len of [2, 3, 4, 1])
    for (let off = 0; off + len <= minLen; off++)
      for (const le of len === 1 ? [false] : [false, true])
        for (const div of [1, 10, 100, 1000]) {
          const s = {charUuid: uuid, type: "int", offset: off, len, le, signed: true, div}, u = {...s, signed: false};
          if (fits(s)) out.push(s); else if (fits(u)) out.push(u);
        }
  return out;
}
function distinctNonZero(){
  const uuid = labels.length ? labels[labels.length - 1].uuid : null;
  return new Set(labels.filter(l => l.uuid === uuid && l.grams !== 0).map(l => l.grams)).size;
}

// =====================================================================
// Pesée
// =====================================================================
let current = null, tare = 0, stable = null, lastFrame = null, selFood = null, gramsDirty = false;
const net = () => current === null ? null : Math.round((current - tare) * 10) / 10;

// ---------- Unité de pesée : g (solides) ou ml (liquides) ----------
// Commande de la BW-SCF5 (application d'origine) : 09 05 07 C5 + unité, écrite sur FFE3.
// Unités de la balance : 01 ml, 02 g, 03 oz, 04 fl.oz, 05 lb:oz — seuls g et ml servent en France.
// En ml la balance affiche l'équivalent eau (1 ml = 1 g) : les valeurs nutritionnelles restent calculées sur le poids.
const SCALE_UNIT = {ml: 0x01, g: 0x02};
let unit = store.get("unit", "g");
let unitPrefs = store.get("unitPrefs", {});      // choix mémorisé par aliment : {idAliment: "g" | "ml"}
const LIQUID_GROUPS = /^(soupes|laits|eaux|boissons sans alcool|boisson alcoolisées|huiles et graisses végétales|huiles de poissons|laits et boissons infantiles)$/;
const LIQUID_NAME = /^(lait|eau|jus|nectar|huile|vinaigre|soupe|veloute|bouillon|boisson|sirop|soda|limonade|cola|the|infusion|tisane|cafe|vin|biere|cidre|champagne|liqueur|rhum|whisky|vodka|pastis|smoothie|kefir|sauce soja)\b/;
const SOLID_FORM = /\b(poudre|moulu|grains?|soluble|lyophilise|deshydrate|cube|tablette|seche|en feuilles?|gelifie|empresure)\b/;
function isLiquid(f){
  if (!f) return false;
  if (typeof f.liq === "boolean") return f.liq;
  const n = f.n || norm(f.name);
  if (SOLID_FORM.test(n)) return false;                         // café moulu, lait en poudre, bouillon cube…
  if (f.grp && LIQUID_GROUPS.test(f.grp)) return !/^(graisse|saindoux|beurre|margarine)/.test(n);
  return LIQUID_NAME.test(n) || /^creme\b.*\b(liquide|fluide)\b/.test(n);
}
const foodUnit = f => unitPrefs[f.id] || (isLiquid(f) ? "ml" : "g");
const unitLong = u => u === "ml" ? "millilitres" : "grammes";
const ffe3 = () => chars.find(x => shortUuid(x.c.uuid) === "ffe3")?.c.uuid;
async function setUnit(u, {why = "", remember = false} = {}){
  if (remember && selFood) { unitPrefs[selFood.id] = u; store.set("unitPrefs", unitPrefs); }
  const changed = u !== unit;
  unit = u; store.set("unit", u);
  renderUnit(why);
  if (!changed) return;
  const w = ffe3();
  if (device?.gatt?.connected && w && isBW()) await writeCmd(w, toHex([0x09, 0x05, 0x07, 0xC5, SCALE_UNIT[u]]));
}
function renderUnit(why = ""){
  $("unitSeg").querySelectorAll("button").forEach(b => { const on = b.dataset.u === unit; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
  $("weightUnit").textContent = unit;
  const lbl = $("gramUnit"); if (lbl) lbl.textContent = unitLong(unit);
  const ua = $("unitAuto"); if (ua) ua.textContent = why;
  showWeight();
}

function showWeight(){
  const connected = !!device?.gatt?.connected;
  if (current === null) {
    $("weight").textContent = "--";
    $("weightSub").textContent = connected ? "Pose quelque chose sur la balance" : "Connecte la balance, ou saisis le poids à la main";
  } else {
    $("weight").textContent = fmtW(net());
    $("weightSub").textContent = tare ? `Tare de l'appli : ${fmtW(tare)} ${unit}` : (connected ? device.name || "Balance connectée" : "");
  }
  const b = $("stableBadge");
  b.hidden = current === null || stable === null;
  b.textContent = stable ? "✓ Stable" : "Pesée en cours…";
  b.classList.toggle("ok", !!stable);
  $("btnTare").disabled = current === null;
  const gi = $("grams");
  if (gi && current !== null && !gramsDirty && document.activeElement !== gi) gi.value = Math.max(0, net());
  renderSelNutri();
}
function renderToday(){
  const n = needs(), t = sum(dayEntries(localDate(new Date())).flatMap(e => e.items).concat(meal.items));
  $("todayStrip").innerHTML = `<div class="trow"><span>Aujourd'hui${meal.items.length ? " (avec le repas en cours)" : ""}</span>`
    + `<span class="num"><b>${nf(t.kcal)}</b> / ${nf(n.goal)} kcal</span></div>`
    + `<div class="tbar"><div style="width:${Math.min(100, t.kcal / n.goal * 100)}%"></div></div>`;
}

// --- Recherche d'aliments ---
const allFoods = () => [...myFoods, ...CIQUAL];
const foodById = id => myFoods.find(f => f.id === id) || CIQUAL.find(f => f.id === id);
function searchFoods(q){
  const words = norm(q).split(" ").filter(Boolean);
  if (!words.length) return [];
  const res = [];
  for (const f of allFoods()) {
    const n = f.n || (f.n = norm(f.name));
    if (!words.every(w => n.includes(w))) continue;
    let s = n.length * 0.25;
    if (n.startsWith(words[0])) s -= 100;
    for (const w of words) if ((" " + n).includes(" " + w)) s -= 15;
    if (/\bcrue?\b|\bcuite?\b/.test(n)) s -= 8;
    if (f.src !== "ciqual") s -= 40;
    res.push([s, f]);
  }
  return res.sort((a, b) => a[0] - b[0]).slice(0, 40).map(x => x[1]);
}
function foodItem(f, attr){
  const src = f.src === "off" ? `<span class="src">OFF</span>` : f.src === "perso" ? `<span class="src">perso</span>` : "";
  const sub = f.brand || f.grp || "";
  return `<li tabindex="0" ${attr}><span class="t"><b>${esc(f.name)}</b>${src}${sub ? `<small>${esc(sub)}</small>` : ""}</span>`
    + `<span class="kcal-tag num">${nf(f.kcal)} kcal</span></li>`;
}
let offResults = [];
function renderResults(){
  const q = $("foodSearch").value;
  let html = "";
  if (!q.trim()) {
    const rec = recents.map(foodById).filter(Boolean);
    if (rec.length) html += `<li class="head">Récemment utilisés</li>` + rec.map(f => foodItem(f, `data-food="${esc(f.id)}"`)).join("");
  } else {
    const list = searchFoods(q);
    html += list.map(f => foodItem(f, `data-food="${esc(f.id)}"`)).join("");
    if (offResults.length) html += `<li class="head">Open Food Facts</li>` + offResults.map((f, i) => foodItem(f, `data-off="${i}"`)).join("");
    if (!list.length && !offResults.length) html += `<li class="empty">${ciqualReady ? "Aucun aliment trouvé. Essaie « Chercher en ligne » ou crée-le." : "Table Ciqual en cours de chargement…"}</li>`;
  }
  $("foodResults").innerHTML = html;
}
function selectFood(f){
  selFood = f; offResults = [];
  $("foodSearch").value = ""; $("foodResults").innerHTML = "";
  renderSel();
  const u = foodUnit(f);
  setUnit(u, {why: unitPrefs[f.id] ? `Unité choisie pour cet aliment : ${unitLong(u)}.`
    : u === "ml" ? "Liquide : balance passée en millilitres (touche g pour peser en grammes)." : ""});
}
function renderSel(){
  if (!selFood) { $("selFood").innerHTML = ""; return; }
  const f = selFood;
  $("selFood").innerHTML = `<div class="selected">
      <div class="name"><div><b>${esc(f.name)}</b>${f.grp || f.brand ? `<div class="hint" style="margin:2px 0 0">${esc(f.brand || f.grp)}</div>` : ""}</div>
        <button class="del" id="btnUnsel" aria-label="Changer d'aliment">${icon("x")}</button></div>
      <div class="per100">Pour 100 g : <b>${nf(f.kcal)} kcal</b> · P ${nf(f.p, 1)} g · G ${nf(f.g, 1)} g · L ${nf(f.l, 1)} g</div>
      <div class="gramrow"><input id="grams" type="number" step="any" inputmode="decimal" aria-label="Quantité"><span id="gramUnit">${unitLong(unit)}</span></div>
      <p class="unit-auto" id="unitAuto"></p>
      <div id="selNutri"></div>
      <button id="btnAdd" class="btn block" style="margin-top:12px">${icon("plus")}Ajouter au repas</button>
    </div>`;
  gramsDirty = false;
  if (current !== null) $("grams").value = Math.max(0, net());
  $("grams").oninput = () => { gramsDirty = true; renderSelNutri(); };
  $("btnUnsel").onclick = () => { selFood = null; renderSel(); $("foodSearch").focus(); renderResults(); };
  $("btnAdd").onclick = addToMeal;
  renderSelNutri();
}
function renderSelNutri(){
  const el = $("selNutri"); if (!el || !selFood) return;
  const g = num($("grams").value);
  if (g > 0) {
    const n = forGrams(selFood, g);
    el.innerHTML = nutriCards(n) + `<div class="extra">Sucres ${nf(n.su, 1)} g · Fibres ${nf(n.fi, 1)} g · Sel ${nf(n.sel, 2)} g</div>`;
  } else el.innerHTML = `<p class="hint" style="text-align:center">Pose l'aliment sur la balance ou saisis son poids.</p>`;
  $("btnAdd").disabled = !(g > 0);
}
function addToMeal(){
  const grams = num($("grams").value);
  if (!selFood || !(grams > 0)) return;
  const it = {name: selFood.name, grams};       // en ml, « grams » = équivalent eau (1 ml = 1 g)
  if (unit === "ml") it.u = "ml";
  for (const k of NUTRI) it[k] = selFood[k] ?? 0;
  meal.items.push(it);
  if (!meal.cat) meal.cat = defaultCat();
  store.set("meal", meal);
  recents = [selFood.id, ...recents.filter(id => id !== selFood.id)].slice(0, 12);
  store.set("recents", recents);
  if (current !== null) tare = current;       // tare automatique pour l'ingrédient suivant
  const fr = window.fridgeOnMeal?.(selFood, grams, unit);   // déduit la quantité du frigo si le produit y est
  selFood = null; renderSel(); renderMeal(); showWeight();
  toast((current !== null ? "Ajouté ✓ — ajoute l'ingrédient suivant, la tare est faite" : "Ajouté au repas ✓") + (fr ? ` · ${fr}` : ""));
}

// --- Repas en cours ---
function defaultCat(){ const d = new Date(), h = d.getHours() + d.getMinutes() / 60; return h < 10.5 ? "pdj" : h < 15 ? "dej" : h < 18 ? "col" : "din"; }
function renderMeal(){
  const cat = meal.cat || defaultCat();
  $("mealCat").innerHTML = Object.entries(CATS).map(([k, v]) => `<button role="radio" aria-checked="${k === cat}" data-cat="${k}" class="${k === cat ? "on" : ""}">${v}</button>`).join("");
  $("mealItems").innerHTML = meal.items.length ? meal.items.map((it, i) =>
    `<li><span class="t"><b>${esc(it.name)}</b><small class="num">${fmtW(it.grams)} ${it.u || "g"}</small></span>`
    + `<span class="num">${nf(forGrams(it, it.grams).kcal)} kcal</span><button class="del" data-delitem="${i}" aria-label="Retirer">${icon("x")}</button></li>`).join("")
    : `<li class="empty">Choisis un aliment, pèse-le, puis ajoute-le.<br>Répète pour chaque ingrédient.</li>`;
  const t = sum(meal.items);
  $("mealKcal").textContent = meal.items.length ? `${nf(t.kcal)} kcal` : "";
  $("mealKcal").hidden = !meal.items.length;
  $("mealTotal").innerHTML = meal.items.length ? nutriCards(t) : "";
  $("btnValidate").disabled = $("btnClearMeal").disabled = !meal.items.length;
  renderToday();
}

// =====================================================================
// Journal
// =====================================================================
let viewDay = localDate(new Date());
const dayEntries = d => journal.filter(e => e.date === d);
function dayName(d){
  const today = localDate(new Date()), y = new Date(); y.setDate(y.getDate() - 1);
  if (d === today) return "Aujourd'hui";
  if (d === localDate(y)) return "Hier";
  return parseDate(d).toLocaleDateString("fr-FR", {weekday: "long", day: "numeric", month: "long"});
}
function renderJournal(){
  $("dayPick").value = viewDay;
  $("dayLabel").textContent = dayName(viewDay);
  const n = needs(), entries = dayEntries(viewDay), t = sum(entries.flatMap(e => e.items));
  const R = 54, C = 2 * Math.PI * R, pct = Math.min(1, t.kcal / n.goal), over = t.kcal > n.goal;
  const ring = `<div class="ring"><svg viewBox="0 0 128 128"><circle cx="64" cy="64" r="${R}" fill="none" stroke="var(--grid)" stroke-width="12"/>`
    + `<circle cx="64" cy="64" r="${R}" fill="none" stroke="${over ? "var(--danger)" : "var(--brand)"}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${C * pct} ${C}"/></svg>`
    + `<div class="c"><b>${nf(t.kcal)}</b><span>sur ${nf(n.goal)} kcal</span></div></div>`;
  const macro = (lbl, v, target, col) => `<div class="macro"><div class="ml"><span>${lbl}</span><span class="num">${nf(v)} / ${nf(target)} g</span></div>`
    + `<div class="mbar"><div style="width:${Math.min(100, v / target * 100)}%;background:${col}"></div></div></div>`;
  const rest = n.goal - t.kcal;
  $("daySummary").innerHTML = `<div class="ringwrap">${ring}<div class="macros">${macro("Protéines", t.p, n.p, "var(--s1)")}${macro("Glucides", t.g, n.g, "var(--s2)")}${macro("Lipides", t.l, n.l, "var(--s3)")}</div></div>`
    + `<div class="restline${rest < 0 ? " over" : ""}">${rest >= 0 ? `Il reste <b class="num">${nf(rest)} kcal</b> pour atteindre l'objectif.` : `Objectif dépassé de <b class="num">${nf(-rest)} kcal</b>.`}`
    + `<span class="hint" style="display:block;margin-top:2px">Sucres ${nf(t.su)} g · Fibres ${nf(t.fi)} g · Sel ${nf(t.sel, 1)} g</span></div>`;
  $("dayMeals").innerHTML = Object.entries(CATS_LONG).map(([k, lbl]) => {
    const es = entries.filter(e => e.cat === k);
    if (!es.length) return "";
    const tot = sum(es.flatMap(e => e.items));
    return `<div class="card mealcard"><div class="card-head"><h2>${lbl}</h2><span class="kcal-tag num">${nf(tot.kcal)} kcal</span></div><ul class="list">`
      + es.map(e => e.items.map((it, i) => `<li><span class="t"><b>${esc(it.name)}</b><small class="num">${fmtW(it.grams)} ${it.u || "g"}</small></span>`
          + `<span class="num">${nf(forGrams(it, it.grams).kcal)} kcal</span><button class="del" data-jdel="${e.id}:${i}" aria-label="Supprimer">${icon("x")}</button></li>`).join("")).join("")
      + `</ul><div class="foot">Protéines ${nf(tot.p, 1)} g · Glucides ${nf(tot.g, 1)} g · Lipides ${nf(tot.l, 1)} g</div></div>`;
  }).join("") || `<div class="card"><ul class="list"><li class="empty">Aucun repas enregistré ce jour-là.</li></ul></div>`;
}

// =====================================================================
// Bilan
// =====================================================================
let periodLen = 7;
function periodDays(){
  const out = [], d = new Date();
  for (let i = periodLen - 1; i >= 0; i--) out.push(localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i)));
  return out.map(date => { const items = dayEntries(date).flatMap(e => e.items); return {date, items, ...sum(items)}; });
}
function niceMax(v){
  const step = 10 ** Math.floor(Math.log10(v / 4));
  for (const m of [1, 2, 2.5, 5, 10]) if (step * m * 4 >= v) return step * m * 4;
  return v;
}
function renderStats(){
  const days = periodDays(), n = needs();
  const W = Math.max(300, Math.round($("chartWrap").clientWidth || 600)), H = 240, ml = 40, mr = 6, mt = 22, mb = 38;
  const top = niceMax(Math.max(n.goal * 1.1, ...days.map(d => d.kcal)));
  const y = v => mt + (H - mt - mb) * (1 - v / top);
  const slot = (W - ml - mr) / days.length, bw = Math.max(3, Math.min(28, slot - 4));
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Calories consommées par jour">`;
  for (let i = 0; i <= 4; i++) {
    const v = top * i / 4;
    s += `<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}" stroke="var(--grid)"/><text x="${ml - 6}" y="${y(v) + 4}" text-anchor="end">${nf(v)}</text>`;
  }
  const every = days.length <= 7 ? 1 : days.length <= 30 ? 5 : 15;
  days.forEach((d, i) => {
    const cx = ml + slot * i + slot / 2;
    if (d.kcal > 0) {
      const x0 = cx - bw / 2, y0 = y(d.kcal), yb = y(0), r = Math.min(4, bw / 2, yb - y0);
      s += `<path d="M${x0},${yb} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${yb} Z" fill="var(--s1)"/>`;
    }
    if ((days.length - 1 - i) % every === 0) {
      const dt = parseDate(d.date);
      const l1 = days.length <= 7 ? dt.toLocaleDateString("fr-FR", {weekday: "short"}).replace(".", "") : dt.getDate();
      const l2 = days.length <= 7 ? dt.getDate() : dt.toLocaleDateString("fr-FR", {month: "short"}).replace(".", "");
      s += `<text x="${cx}" y="${H - 20}" text-anchor="middle">${l1}</text><text x="${cx}" y="${H - 5}" text-anchor="middle">${l2}</text>`;
    }
    s += `<rect x="${ml + slot * i}" y="${mt}" width="${slot}" height="${H - mt - mb}" fill="transparent" data-i="${i}"/>`;
  });
  s += `<line x1="${ml}" x2="${W - mr}" y1="${y(n.goal)}" y2="${y(n.goal)}" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="5 4" pointer-events="none"/>`
    + `<text x="${W - mr}" y="${y(n.goal) - 6}" text-anchor="end" style="fill:var(--ink-2);font-weight:600">Objectif ${nf(n.goal)}</text></svg>`;
  $("chartWrap").innerHTML = `<div id="tip"></div>` + s;
  const svg = $("chartWrap").querySelector("svg"), tip = $("tip");
  const showTip = e => {
    const i = e.target.dataset?.i;
    if (i === undefined) { tip.style.display = "none"; return; }
    const d = days[+i];
    tip.innerHTML = `<b>${parseDate(d.date).toLocaleDateString("fr-FR", {weekday: "long", day: "numeric", month: "long"})}</b><br>`
      + (d.kcal ? `${nf(d.kcal)} kcal · P ${nf(d.p)} g · G ${nf(d.g)} g · L ${nf(d.l)} g` : "Rien d'enregistré");
    tip.style.display = "block";
    const wr = $("chartWrap").getBoundingClientRect(), rr = e.target.getBoundingClientRect();
    tip.style.left = Math.max(0, Math.min(wr.width - tip.offsetWidth, rr.left - wr.left + rr.width / 2 - tip.offsetWidth / 2)) + "px";
    tip.style.top = "-8px";
  };
  svg.addEventListener("pointermove", showTip);
  svg.addEventListener("click", showTip);
  svg.addEventListener("pointerleave", () => tip.style.display = "none");

  const filled = days.filter(d => d.kcal > 0);
  $("chartNote").textContent = filled.length ? `${filled.length} jour(s) renseigné(s) sur ${days.length}.` : "Aucun repas enregistré sur cette période.";
  $("statsTable").innerHTML = `<table><tr><th>Jour</th><th class="r">kcal</th><th class="r">P (g)</th><th class="r">G (g)</th><th class="r">L (g)</th></tr>`
    + days.slice().reverse().map(d => `<tr><td>${parseDate(d.date).toLocaleDateString("fr-FR", {weekday: "short", day: "numeric", month: "short"})}</td>`
      + `<td class="r">${d.kcal ? nf(d.kcal) : "—"}</td><td class="r">${d.kcal ? nf(d.p) : ""}</td><td class="r">${d.kcal ? nf(d.g) : ""}</td><td class="r">${d.kcal ? nf(d.l) : ""}</td></tr>`).join("") + `</table>`;

  if (!filled.length) { $("statsAvg").innerHTML = `<p class="hint">Les moyennes apparaîtront dès que des repas seront enregistrés.</p>`; return; }
  const k = filled.length, avg = {};
  for (const key of NUTRI) avg[key] = filled.reduce((a, d) => a + d[key], 0) / k;
  const eP = avg.p * 4, eG = avg.g * 4, eL = avg.l * 9, eT = eP + eG + eL || 1;
  const parts = [["Protéines", eP, avg.p, "var(--s1)", "10 à 20 %"], ["Glucides", eG, avg.g, "var(--s2)", "40 à 55 %"], ["Lipides", eL, avg.l, "var(--s3)", "35 à 40 %"]];
  $("statsAvg").innerHTML = `<div class="bigstat"><b>${nf(avg.kcal)}</b><span>kcal par jour renseigné</span></div><p class="hint" style="margin-top:0">Objectif : ${nf(n.goal)} kcal</p>`
    + `<h3>Répartition de l'énergie</h3><div class="stack">${parts.map(p => `<div style="width:${p[1] / eT * 100}%;background:${p[3]}" title="${p[0]}"></div>`).join("")}</div>`
    + `<ul class="list">${parts.map(p => `<li><span class="t"><span class="sw" style="background:${p[3]}"></span>${p[0]}</span>`
      + `<span class="num"><b>${nf(p[1] / eT * 100)} %</b> · ${nf(p[2])} g/j <small class="hint">(repère ${p[4]})</small></span></li>`).join("")}</ul>`
    + `<div class="minis"><div><b>${nf(avg.su)} g</b><span>Sucres / jour</span></div><div><b>${nf(avg.fi)} g</b><span>Fibres / jour</span></div><div><b>${nf(avg.sel, 1)} g</b><span>Sel / jour</span></div></div>`
    + `<p class="hint">Repères adultes : fibres ≥ 30 g/j, sel ≤ 5 g/j (OMS).</p>`;
}
function exportCsv(){
  const days = periodDays(), rows = [];
  for (const d of days) for (const e of dayEntries(d.date)) for (const it of e.items) rows.push({date: d.date, cat: CATS_LONG[e.cat], name: it.name, grams: it.grams, ...forGrams(it, it.grams)});
  if (!rows.length) return toast("Aucun repas sur cette période.");
  const f = (v, dd) => nf(v, dd).replace(/\s/g, "");
  const lines = ["Date;Repas;Aliment;Poids (g);kcal;Protéines (g);Glucides (g);Lipides (g);Sucres (g);Fibres (g);Sel (g)",
    ...rows.map(r => [r.date, r.cat, `"${r.name.replace(/"/g, '""')}"`, f(r.grams, 1), f(r.kcal, 0), f(r.p, 1), f(r.g, 1), f(r.l, 1), f(r.su, 1), f(r.fi, 1), f(r.sel, 2)].join(";"))];
  download(`journal-alimentaire_${days[0].date}_${days[days.length - 1].date}.csv`, "﻿" + lines.join("\r\n"), "text/csv;charset=utf-8");
}
function printReport(){
  const days = periodDays(), n = needs(), filled = days.filter(d => d.kcal > 0);
  if (!filled.length) return toast("Aucun repas sur cette période.");
  const k = filled.length, avg = key => filled.reduce((a, d) => a + d[key], 0) / k;
  const prof = [profile.sex === "m" ? "Homme" : "Femme", num(profile.age) && `${profile.age} ans`, num(profile.height) && `${profile.height} cm`, num(profile.weight) && `${profile.weight} kg`].filter(Boolean).join(", ");
  let h = `<h1>Journal alimentaire</h1><p>Du ${longDate(days[0].date)} au ${longDate(days[days.length - 1].date)} · édité le ${new Date().toLocaleDateString("fr-FR")}</p>`
    + `<p>Profil : ${esc(prof)} · Objectif : ${nf(n.goal)} kcal/jour</p>`
    + `<h2>Moyennes (${k} jour(s) renseigné(s))</h2><table><tr><th class="r">kcal</th><th class="r">Protéines</th><th class="r">Glucides</th><th class="r">Lipides</th><th class="r">Sucres</th><th class="r">Fibres</th><th class="r">Sel</th></tr>`
    + `<tr><td class="r">${nf(avg("kcal"))}</td><td class="r">${nf(avg("p"), 1)} g</td><td class="r">${nf(avg("g"), 1)} g</td><td class="r">${nf(avg("l"), 1)} g</td><td class="r">${nf(avg("su"), 1)} g</td><td class="r">${nf(avg("fi"), 1)} g</td><td class="r">${nf(avg("sel"), 1)} g</td></tr></table>`;
  for (const d of filled) {
    h += `<h2>${longDate(d.date)}</h2><table><tr><th>Repas</th><th>Aliment</th><th class="r">g</th><th class="r">kcal</th><th class="r">P</th><th class="r">G</th><th class="r">L</th></tr>`;
    for (const [key, lbl] of Object.entries(CATS_LONG)) for (const e of dayEntries(d.date).filter(e => e.cat === key)) for (const it of e.items) {
      const x = forGrams(it, it.grams);
      h += `<tr><td>${lbl}</td><td>${esc(it.name)}</td><td class="r">${nf(it.grams)}</td><td class="r">${nf(x.kcal)}</td><td class="r">${nf(x.p, 1)}</td><td class="r">${nf(x.g, 1)}</td><td class="r">${nf(x.l, 1)}</td></tr>`;
    }
    h += `<tr class="tot"><td colspan="3">Total</td><td class="r">${nf(d.kcal)}</td><td class="r">${nf(d.p, 1)}</td><td class="r">${nf(d.g, 1)}</td><td class="r">${nf(d.l, 1)}</td></tr></table>`;
  }
  h += `<p style="margin-top:14px;font-size:8pt">Source des valeurs nutritionnelles : Anses. 2025. Table de composition nutritionnelle des aliments Ciqual ; étiquettes et Open Food Facts pour les produits de marque.</p>`;
  $("printArea").innerHTML = h;
  window.print();
}

// =====================================================================
// Profil
// =====================================================================
function renderProfile(){
  $("pSex").value = profile.sex; $("pAge").value = profile.age; $("pHeight").value = profile.height;
  $("pWeight").value = profile.weight; $("pPal").value = profile.pal; $("pGoal").value = profile.goal;
  renderNeeds(); renderCustomFoods();
}
function renderNeeds(){
  const n = needs();
  $("needs").innerHTML = (n.bmr ? `<div class="bigstat"><b>${nf(n.goal)}</b><span>kcal / jour${n.custom ? " (objectif personnalisé)" : ""}</span></div>`
      + `<p class="hint">Métabolisme de base ${nf(n.bmr)} kcal · besoin estimé avec ton activité ${nf(n.tdee)} kcal.</p>`
    : `<div class="bigstat"><b>${nf(n.goal)}</b><span>kcal / jour</span></div><p class="hint">${n.custom ? "Objectif personnalisé." : "Valeur par défaut : renseigne âge, taille et poids pour un calcul personnalisé."}</p>`)
    + `<p class="hint" style="margin-bottom:0">Repères : protéines ≈ ${nf(n.p)} g · glucides ≈ ${nf(n.g)} g · lipides ≈ ${nf(n.l)} g par jour.</p>`;
}
function renderCustomFoods(){
  $("customFoods").innerHTML = myFoods.length ? myFoods.map((f, i) => `<li><span class="t"><b>${esc(f.name)}</b>${f.src === "off" ? '<span class="src">OFF</span>' : ""}`
      + `<small>${nf(f.kcal)} kcal · P ${nf(f.p, 1)} · G ${nf(f.g, 1)} · L ${nf(f.l, 1)} g /100 g</small></span>`
      + `<button class="del" data-delfood="${i}" aria-label="Supprimer">${icon("x")}</button></li>`).join("")
    : `<li class="empty">Les aliments que tu crées ou trouves sur Open Food Facts apparaîtront ici.</li>`;
}

// =====================================================================
// Réglage du décodage
// =====================================================================
function renderDecoder(){
  $("decoderState").innerHTML = `<span class="ok">Décodage actif :</span> ${esc(describe(decoder))} (caractéristique ${esc(shortUuid(decoder.charUuid))})${isBW() ? " — format BW-SCF5 intégré" : ""}`;
  $("labels").innerHTML = labels.map((l, i) => `<li><span class="t"><b>${fmtW(l.grams)} g</b> <span class="mono">${esc(l.hex)}</span></span>`
    + `<button class="del" data-dellabel="${i}">${icon("x")}</button></li>`).join("");
  const cands = findCandidates(), lf = lastFrame;
  $("candidates").innerHTML = !labels.length ? `<li class="empty">Associe au moins une trame à un poids.</li>`
    : !cands.length ? `<li class="empty bad">Aucune interprétation ne colle à tous les poids.</li>`
    : cands.slice(0, 12).map((c, i) => {
        const now = lf ? decodeWith(c, lf.uuid, lf.bytes) : null, active = JSON.stringify(decoder) === JSON.stringify(c);
        return `<li><span class="t">${esc(describe(c))}${now !== null ? `<small>→ ${fmtW(now)} g maintenant</small>` : ""}</span>`
          + (active ? `<span class="ok">utilisée</span>` : `<button class="btn mini" data-cand="${i}">Utiliser</button>`) + `</li>`;
      }).join("") + (distinctNonZero() < 2 ? `<li class="empty">Ajoute un deuxième poids différent pour lever l'ambiguïté.</li>` : "");
  $("candidates")._cands = cands;
}

// ---------- Journal Bluetooth ----------
const logLines = [];
let lastLogKey = null;
function log(msg, key){
  if (key && key === lastLogKey) { const l = logLines[logLines.length - 1]; l.n++; l.text = l.base + `  (×${l.n})`; }
  else { const base = `${new Date().toLocaleTimeString("fr-FR")}  ${msg}`; logLines.push({base, text: base, n: 1}); if (logLines.length > 400) logLines.shift(); }
  lastLogKey = key || null;
  const el = $("log"), atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.textContent = logLines.map(l => l.text).join("\n");
  if (atBottom) el.scrollTop = el.scrollHeight;
}

// =====================================================================
// Bluetooth
// =====================================================================
let device = null, chars = [];
function setStatus(text, state){
  $("status").textContent = text;
  $("btnConnect").classList.toggle("on", state === "on");
  $("btnConnect").classList.toggle("busy", state === "busy");
  $("btnConnect").classList.toggle("wait", state === "wait");
  $("btnConnect").title = state === "wait" ? "L'appli se reconnectera dès que la balance s'allume" : "";
}
function servicesList(){
  const list = [...KNOWN_SERVICES];
  for (const raw of $("extraUuid").value.toLowerCase().split(/[\s,;]+/)) {
    const x = raw.replace(/^0x/, "");
    if (!x) continue;
    if (/^[0-9a-f]{4}$|^[0-9a-f]{8}$/.test(x)) list.push(parseInt(x, 16));
    else if (/^[0-9a-f]{32}$/.test(x)) list.push(x.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"));
    else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)) list.push(x);
    else log(`UUID ignoré (format non reconnu) : ${raw}`);
  }
  return list;
}
async function connect(){
  if (!navigator.bluetooth) {
    alert("Ce navigateur ne gère pas le Bluetooth web. Utilise Chrome (ou Brave avec l'option Web Bluetooth activée).");
    return;
  }
  try {
    device = await navigator.bluetooth.requestDevice({filters: [{namePrefix: "BW-"}, {services: [0xffe0]}], optionalServices: servicesList()});
  } catch (e) { if (e.name !== "NotFoundError") log("Erreur : " + e.message); return; }
  store.set("deviceName", device.name || "");
  store.set("deviceId", device.id);
  adoptDevice(device);
  await connectGatt();
}
function adoptDevice(d){
  device = d;
  if (d._mns) return;                   // écouteurs déjà posés
  d._mns = true;
  d.addEventListener("gattserverdisconnected", onDisconnected);
  d.addEventListener("advertisementreceived", () => { if (autoOn && !d.gatt.connected) tryReconnect("annonce reçue"); });
}

// ---------- Reconnexion automatique ----------
// Tant que la page est ouverte, l'appli guette la balance et s'y reconnecte dès qu'elle se rallume :
//  - par les annonces Bluetooth (watchAdvertisements) quand le navigateur le permet,
//  - sinon par une tentative de connexion toutes les 4 s.
let autoOn = false, autoTimer = null, reconnecting = false;
async function tryReconnect(why){
  if (!device || device.gatt.connected || reconnecting || document.visibilityState !== "visible") return;
  reconnecting = true;
  try {
    // une tentative ne doit pas rester bloquée si la balance est éteinte
    await Promise.race([device.gatt.connect(), new Promise((_, rej) => setTimeout(() => rej(new Error("délai dépassé")), 8000))]);
    log(`Balance retrouvée (${why})`);
    await connectGatt(true);
  } catch {
    if (device.gatt.connected) try { device.gatt.disconnect(); } catch {}
  }
  reconnecting = false;
}
function startAutoReconnect(){
  if (!device) return;
  autoOn = true;
  setStatus("En attente…", "wait");
  if (device.watchAdvertisements && !device.watchingAdvertisements) device.watchAdvertisements().catch(() => {});
  clearInterval(autoTimer);
  autoTimer = setInterval(() => tryReconnect("nouvel essai"), 4000);
  tryReconnect("nouvel essai");
}
function stopAutoReconnect(){
  autoOn = false; clearInterval(autoTimer); autoTimer = null;
  try { if (device?.watchingAdvertisements) device.unwatchAdvertisements?.(); } catch {}
}
// Au lancement : si le navigateur se souvient de la balance autorisée, on la guette sans rien demander
async function autoStart(){
  if (!navigator.bluetooth?.getDevices) return;
  try {
    const list = await navigator.bluetooth.getDevices();
    const id = store.get("deviceId", null), name = store.get("deviceName", "");
    const d = list.find(x => x.id === id) || list.find(x => name && x.name === name) || list.find(x => /^BW-/i.test(x.name || ""));
    if (!d) return;
    adoptDevice(d);
    log(`Balance mémorisée : ${d.name || "?"} — connexion automatique activée`);
    startAutoReconnect();
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && autoOn) tryReconnect("retour dans l'appli"); });
function onValue(e){
  const v = e.target.value;
  onFrame(e.target.uuid, new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
}
function onFrame(uuid, b){
  lastFrame = {uuid, bytes: b};
  const hex = toHex(b), a = asciiOf(b);
  log(`[${shortUuid(uuid)}] ${hex}${a ? `  "${a}"` : ""}`, uuid + hex);
  if (isBW() && b.length >= 4 && b[0] === 0x08 && b[3] === 0xC5) { log(`La balance a bien reçu le changement d'unité (${unit})`); return; }
  const g = isBW() && b.length >= 4 && b[3] !== 0xB0 ? null : decode(uuid, b);   // seules les trames B0 portent le poids
  if (g !== null && Number.isFinite(g)) {
    stable = isBW() && b.length === 7 && b[0] === 0x08 ? b[4] === 0 : null;
    if (tare !== 0 && Math.abs(g) <= 1) tare = 0;   // TARE faite sur la balance : on annule celle de l'appli
    current = g; showWeight();
  }
  $("btnLabel").disabled = false;
  if ($("setup").open) renderDecoder();
}
// Connexion « légère » à la balance Bewell : uniquement FFE1 (poids) et FFE3 (commandes), comme l'appli
// d'origine. On ne lit rien d'autre : lire les caractéristiques protégées fait demander le code PIN par Android.
async function connectBewell(server){
  const svc = await server.getPrimaryService(0xffe0);
  const cs = await svc.getCharacteristics();
  return cs.map(c => ({svc: svc.uuid, c}));
}
async function connectFull(server){
  const out = [];
  for (const s of await server.getPrimaryServices()) {
    let cs = [];
    try { cs = await s.getCharacteristics(); } catch {}
    for (const c of cs) out.push({svc: s.uuid, c});
  }
  return out;
}
async function connectGatt(auto = false){
  if (!auto) setStatus("Connexion…", "busy");
  try {
    const server = device.gatt.connected ? device.gatt : await device.gatt.connect();
    const full = $("fullScan").checked || !/^BW-/i.test(device.name || "");
    chars = [];
    if (!full) try { chars = await connectBewell(server); } catch { log("Service FFE0 introuvable : connexion complète"); }
    if (!chars.length) chars = await connectFull(server);
    renderChars();
    if (!chars.length) log("Aucune caractéristique accessible. Indique l'UUID du service de la balance, puis reconnecte.");
    for (const {c} of chars) {
      if (c.properties.notify || c.properties.indicate) {
        c.removeEventListener("characteristicvaluechanged", onValue);
        c.addEventListener("characteristicvaluechanged", onValue);
        try { await c.startNotifications(); log(`Abonné à ${shortUuid(c.uuid)}`); }
        catch (e) { log(`Abonnement impossible à ${shortUuid(c.uuid)} : ${e.message}`); }
      }
    }
    if (full) for (const {c} of chars) {
      if (c.properties.read) {
        try { const v = await c.readValue(), b = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)), a = asciiOf(b);
              log(`Lecture ${shortUuid(c.uuid)} : ${toHex(b)}${a ? `  "${a}"` : ""}`); } catch {}
      }
    }
    stopAutoReconnect(); autoOn = true;      // reste « armé » pour la prochaine extinction
    setStatus(device.name || "Connectée", "on");
    if (auto && navigator.vibrate) navigator.vibrate(40);
    const init = store.get("initCmd", null);
    if (init) await writeCmd(init.uuid, init.hex);
    // La balance redémarre dans sa dernière unité : on lui renvoie celle de l'appli
    if (ffe3() && isBW()) await writeCmd(ffe3(), toHex([0x09, 0x05, 0x07, 0xC5, SCALE_UNIT[unit]]));
  } catch (e) {
    showWeight();
    if (auto) throw e;
    log("Erreur de connexion : " + e.message);
    startAutoReconnect();
    return;
  }
  showWeight();
}
let manualDisconnect = false;
function onDisconnected(){
  current = null; stable = null; tare = 0; showWeight();
  if (manualDisconnect) { manualDisconnect = false; stopAutoReconnect(); setStatus("Connecter"); return; }
  log("Balance déconnectée (éteinte ?) : elle sera reconnectée automatiquement dès qu'elle se rallume.");
  startAutoReconnect();
}
function renderChars(){
  $("chars").innerHTML = chars.map(({svc, c}) => {
    const props = ["read", "write", "writeWithoutResponse", "notify", "indicate"].filter(k => c.properties[k]).join(", ");
    return `<li><span class="t">${esc(shortUuid(svc))} › ${esc(shortUuid(c.uuid))}</span><span class="hint">${props}</span></li>`;
  }).join("") || `<li class="empty">—</li>`;
  const w = chars.filter(({c}) => c.properties.write || c.properties.writeWithoutResponse);
  $("writeChar").innerHTML = w.map(({c}) => `<option value="${c.uuid}">${esc(shortUuid(c.uuid))}</option>`).join("") || `<option value="">Aucune caractéristique inscriptible</option>`;
  $("btnWrite").disabled = !w.length;
  const init = store.get("initCmd", null);
  if (init) { $("writeChar").value = init.uuid; $("writeHex").value = init.hex; $("sendOnConnect").checked = true; }
}
async function writeCmd(uuid, hex){
  const ch = chars.find(x => x.c.uuid === uuid)?.c;
  if (!ch) { log("Caractéristique introuvable pour l'envoi"); return; }
  try {
    const data = fromHex(hex);
    if (ch.properties.write) await ch.writeValueWithResponse(data); else await ch.writeValueWithoutResponse(data);
    log(`Envoyé à ${shortUuid(uuid)} : ${toHex(data)}`);
  } catch (e) { log("Échec de l'envoi : " + e.message); }
}

// =====================================================================
// Événements
// =====================================================================
document.querySelectorAll(".tabbar button").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabbar button").forEach(x => x.classList.toggle("on", x === b));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.id === "tab-" + b.dataset.tab));
  window.scrollTo(0, 0);
  if (b.dataset.tab === "journal") renderJournal();
  if (b.dataset.tab === "stats") renderStats();
  if (b.dataset.tab === "profile") { renderProfile(); renderDecoder(); }
  if (b.dataset.tab === "weigh") renderToday();
});

$("btnConnect").onclick = () => { if (device?.gatt?.connected) { if (confirm("Déconnecter la balance ?")) { manualDisconnect = true; device.gatt.disconnect(); } } else connect(); };
$("btnTare").onclick = () => { tare = tare ? 0 : (current ?? 0); showWeight(); };
$("unitSeg").onclick = e => {
  const u = e.target.closest("[data-u]")?.dataset.u; if (!u) return;
  setUnit(u, {remember: true, why: selFood ? `Retenu : « ${selFood.name} » sera toujours pesé en ${unitLong(u)}.` : ""});
};

let searchTimer;
$("foodSearch").oninput = () => { offResults = []; clearTimeout(searchTimer); searchTimer = setTimeout(renderResults, 120); };
$("foodSearch").onfocus = renderResults;
const pickResult = li => {
  if (!li) return;
  if (li.dataset.food) selectFood(foodById(li.dataset.food));
  else if (li.dataset.off !== undefined) {
    const f = offResults[+li.dataset.off];
    if (!myFoods.some(x => x.id === f.id)) { myFoods.unshift(f); store.set("foods", myFoods); }
    selectFood(f);
  }
};
$("foodResults").onclick = e => pickResult(e.target.closest("li"));
$("foodResults").onkeydown = e => { if (e.key === "Enter") pickResult(e.target.closest("li")); };
// Produit Open Food Facts → aliment de l'appli (valeurs pour 100 g)
const OFF_FIELDS = "code,product_name,product_name_fr,brands,nutriments,quantity,product_quantity_unit";
function offToFood(p){
  const n = p.nutriments || {};
  const kcal = n["energy-kcal_100g"] ?? (n["energy_100g"] ? n["energy_100g"] / 4.184 : null);
  const name = (p.product_name_fr || p.product_name || "").trim();
  if (!name || kcal == null) return null;
  return {id: "o:" + p.code, name, brand: (p.brands || "").split(",")[0].trim(), kcal: +kcal,
    p: +(n.proteins_100g || 0), g: +(n.carbohydrates_100g || 0), l: +(n.fat_100g || 0),
    su: +(n.sugars_100g || 0), fi: +(n.fiber_100g || 0), ags: +(n["saturated-fat_100g"] || 0), sel: +(n.salt_100g || 0), src: "off",
    code: p.code, liq: p.product_quantity_unit === "ml" || /\d\s*(ml|cl|l)\b/i.test(p.quantity || "")};   // vendu en volume = liquide
}

// ---------- Lecteur de code-barre ----------
// Caméra + BarcodeDetector (intégré à Chrome sur Android) ; saisie des chiffres possible dans tous les cas.
const BARCODE_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
let scanStream = null, scanTimer = null, scanBusy = false, scanLoop = null;
let scanTarget = "meal";                    // "meal" : peser le produit ; "fridge" : le ranger dans le frigo
const scanDone = f => scanTarget === "fridge" && window.fridgeFromScan ? window.fridgeFromScan(f) : selectFood(f);
function gtinValid(code){
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  const d = code.split("").map(Number), check = d.pop();
  const s = d.reverse().reduce((a, x, i) => a + x * (i % 2 ? 1 : 3), 0);
  return (10 - s % 10) % 10 === check;
}
async function openScanner(){
  $("scanner").hidden = false; $("scanCode").value = ""; scanBusy = false;
  const msg = t => $("scanMsg").textContent = t;
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
    msg("Ce navigateur ne sait pas lire les codes-barres avec la caméra : tape les chiffres sous le code.");
    $("scanCode").focus(); return;
  }
  let formats = BARCODE_FORMATS;
  try { const sup = await BarcodeDetector.getSupportedFormats(); formats = BARCODE_FORMATS.filter(f => sup.includes(f)); } catch {}
  if (!formats.length) { msg("La lecture des codes-barres n'est pas disponible sur ce téléphone : tape les chiffres."); return; }
  const detector = new BarcodeDetector({formats});
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}, width: {ideal: 1280}}, audio: false});
  } catch (e) {
    msg(e.name === "NotAllowedError" ? "Accès à la caméra refusé. Autorise-le dans les réglages du site, ou tape les chiffres." : "Caméra indisponible : tape les chiffres du code.");
    return;
  }
  if ($("scanner").hidden) { stopCamera(); return; }   // fermé pendant la demande d'autorisation
  const v = $("scanVideo"); v.srcObject = scanStream; await v.play().catch(() => {});
  msg("Vise le code-barre du produit");
  const loop = scanLoop = async () => {
    if (!scanStream || scanBusy) return;
    try {
      const codes = await detector.detect(v);
      const c = codes.map(x => x.rawValue).find(gtinValid);
      if (c) { if (navigator.vibrate) navigator.vibrate(80); await lookupBarcode(c); }
    } catch {}
    if (scanStream && !scanBusy) scanTimer = setTimeout(loop, 200);
  };
  loop();
}
function stopCamera(){
  clearTimeout(scanTimer); scanTimer = null;
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  $("scanVideo").srcObject = null;
}
function closeScanner(){ stopCamera(); $("scanner").hidden = true; }
async function lookupBarcode(code){
  if (scanBusy) return;
  scanBusy = true;
  const msg = t => $("scanMsg").textContent = t;
  // Déjà utilisé : on le reprend dans « Mes aliments », même hors connexion
  const known = myFoods.find(f => f.id === "o:" + code || f.code === code);
  if (known) { closeScanner(); scanDone(known); toast(`${known.name} ✓`); return; }
  msg(`Code ${code} : recherche sur Open Food Facts…`);
  try {
    const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${OFF_FIELDS}`);
    const data = r.status === 404 ? {status: 0} : r.ok ? await r.json() : Promise.reject(new Error(r.status));
    const f = data.status === 1 && data.product ? offToFood({...data.product, code: data.product.code || code}) : null;
    if (f) {
      myFoods.unshift(f); store.set("foods", myFoods);
      closeScanner(); scanDone(f); toast(`${f.name}${f.brand ? " — " + f.brand : ""} ✓`);
      return;
    }
    // Produit inconnu ou sans valeurs nutritionnelles : on propose de le créer
    closeScanner();
    if (scanTarget === "fridge") {           // pour le frigo, un nom suffit
      window.fridgeFromScan?.(null, data.product ? (data.product.product_name_fr || data.product.product_name || "") : "", code);
      toast(data.product ? "Produit trouvé sans valeurs nutritionnelles : il est rangé sous son nom." : `Code ${code} inconnu : indique le nom du produit.`);
      return;
    }
    $("newFood").hidden = false;
    $("nfName").value = data.product ? (data.product.product_name_fr || data.product.product_name || "") : "";
    $("nfName").focus();
    toast(data.product ? "Produit trouvé, mais sans valeurs nutritionnelles : recopie-les depuis l'emballage." : `Code ${code} inconnu d'Open Food Facts : crée l'aliment à partir de l'emballage.`);
  } catch {
    msg("Open Food Facts ne répond pas (connexion ?). Nouvel essai dans un instant…");
    // petite pause avant de relire un code, pour ne pas renvoyer la même demande en boucle
    setTimeout(() => { scanBusy = false; if (scanStream && scanLoop) scanLoop(); }, 2500);
  }
}
$("btnScan").onclick = () => { scanTarget = "meal"; openScanner(); };
$("scanClose").onclick = closeScanner;
$("scanGo").onclick = () => {
  const c = $("scanCode").value.replace(/\D/g, "");
  if (!gtinValid(c)) return toast("Code incomplet ou mal tapé : vérifie les 8 ou 13 chiffres sous les barres.");
  lookupBarcode(c);
};
$("scanCode").onkeydown = e => { if (e.key === "Enter") $("scanGo").click(); };
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("scanner").hidden) closeScanner(); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && !$("scanner").hidden) closeScanner(); });

$("btnOff").onclick = async () => {
  const q = $("foodSearch").value.trim();
  if (!q) { toast("Tape d'abord le nom du produit."); $("foodSearch").focus(); return; }
  const btn = $("btnOff"); btn.disabled = true;
  try {
    const url = "https://world.openfoodfacts.org/cgi/search.pl?search_simple=1&action=process&json=1&page_size=20&lc=fr"
      + "&fields=code,product_name,product_name_fr,brands,nutriments,quantity,product_quantity_unit&search_terms=" + encodeURIComponent(q);
    const r = await fetch(url); if (!r.ok) throw new Error("HTTP " + r.status);
    const data = await r.json();
    offResults = (data.products || []).map(offToFood).filter(Boolean);
    if (!offResults.length) toast("Rien trouvé sur Open Food Facts.");
    renderResults();
  } catch { toast("Open Food Facts ne répond pas. Réessaie plus tard."); }
  btn.disabled = false;
};
$("btnNewFood").onclick = () => { $("newFood").hidden = false; $("nfName").value = $("foodSearch").value.trim(); $("nfName").focus(); };
$("btnCancelFood").onclick = () => $("newFood").hidden = true;
$("btnSaveFood").onclick = () => {
  const name = $("nfName").value.trim(), kcal = num($("nfKcal").value);
  if (!name || kcal === null) return toast("Indique au moins le nom et les kcal pour 100 g.");
  const f = {id: "c:" + Date.now(), name, kcal, p: num($("nfP").value) || 0, g: num($("nfG").value) || 0, l: num($("nfL").value) || 0, src: "perso"};
  myFoods.unshift(f); store.set("foods", myFoods);
  ["nfName", "nfKcal", "nfP", "nfG", "nfL"].forEach(id => $(id).value = "");
  $("newFood").hidden = true;
  selectFood(f);
};

$("mealCat").onclick = e => { const c = e.target.dataset.cat; if (!c) return; meal.cat = c; store.set("meal", meal); renderMeal(); };
$("mealItems").onclick = e => { const i = e.target.closest("[data-delitem]")?.dataset.delitem; if (i === undefined) return; meal.items.splice(+i, 1); store.set("meal", meal); renderMeal(); };
$("btnClearMeal").onclick = () => { if (confirm("Vider le repas en cours ?")) { meal = {cat: null, items: []}; store.set("meal", meal); renderMeal(); } };
$("btnValidate").onclick = () => {
  if (!meal.items.length) return;
  const cat = meal.cat || defaultCat(), kcal = sum(meal.items).kcal;
  journal.push({id: String(Date.now()), date: localDate(new Date()), t: Date.now(), cat, items: meal.items});
  store.set("journal", journal);
  meal = {cat: null, items: []}; store.set("meal", meal); renderMeal();
  tare = 0; showWeight();
  toast(`${CATS_LONG[cat]} enregistré : ${nf(kcal)} kcal ✓`);
};

$("dayPick").onchange = () => { if ($("dayPick").value) { viewDay = $("dayPick").value; renderJournal(); } };
const shiftDay = n => { const d = parseDate(viewDay); d.setDate(d.getDate() + n); viewDay = localDate(d); renderJournal(); };
$("dayPrev").onclick = () => shiftDay(-1);
$("dayNext").onclick = () => shiftDay(1);
$("dayMeals").onclick = e => {
  const v = e.target.closest("[data-jdel]")?.dataset.jdel; if (!v) return;
  const [id, i] = v.split(":"), entry = journal.find(x => x.id === id); if (!entry) return;
  if (!confirm(`Supprimer « ${entry.items[+i].name} » du journal ?`)) return;
  entry.items.splice(+i, 1);
  if (!entry.items.length) journal = journal.filter(x => x !== entry);
  store.set("journal", journal); renderJournal();
};

$("period").onclick = e => {
  const p = e.target.dataset.p; if (!p) return;
  periodLen = +p; $("period").querySelectorAll("button").forEach(b => b.classList.toggle("on", b === e.target)); renderStats();
};
$("btnCsv").onclick = exportCsv;
$("btnPrint").onclick = printReport;

for (const id of ["pSex", "pAge", "pHeight", "pWeight", "pPal", "pGoal"]) $(id).oninput = $(id).onchange = () => {
  profile = {sex: $("pSex").value, age: $("pAge").value, height: $("pHeight").value, weight: $("pWeight").value, pal: $("pPal").value, goal: $("pGoal").value};
  store.set("profile", profile); renderNeeds();
};
$("customFoods").onclick = e => {
  const i = e.target.closest("[data-delfood]")?.dataset.delfood; if (i === undefined) return;
  if (!confirm(`Supprimer « ${myFoods[+i].name} » ? (le journal n'est pas modifié)`)) return;
  myFoods.splice(+i, 1); store.set("foods", myFoods); renderCustomFoods();
};

const BACKUP_KEYS = ["journal", "foods", "recents", "profile", "meal", "decoder", "labels", "initCmd", "extraUuid", "unitPrefs", "fridge", "shopping", "ticketMap"];
function backupData(){
  const data = {app: "ma-balance", version: 3, date: new Date().toISOString()};
  for (const k of BACKUP_KEYS) data[k] = store.get(k, null);
  return data;
}
$("btnBackup").onclick = () => {
  download(`mynutriscale_sauvegarde_${localDate(new Date())}.json`, JSON.stringify(backupData(), null, 1), "application/json");
};

// ---------- Copie automatique sur Home Assistant (intégration « mynutriscale_sync ») ----------
// Le jeton reste sur ce téléphone ; il n'est jamais mis dans les sauvegardes exportées.
const ha = {
  url: () => (store.get("haUrl", "") || "").trim().replace(/\/+$/, ""),
  token: () => (store.get("haToken", "") || "").trim(),
  ready: () => /^https:\/\/.+/i.test(ha.url()) && ha.token().length > 20,
  endpoint: () => ha.url() + "/api/mynutriscale_sync/mynutriscale",
  headers: () => ({Authorization: "Bearer " + ha.token(), "Content-Type": "application/json"}),
};
let haTimer = null, haBusy = false;
function haExplain(e, status){
  if (status === 401) return "jeton refusé (vérifie-le ou crée-en un nouveau)";
  if (status === 403) return "le jeton doit appartenir à un compte administrateur";
  if (status === 404) return "intégration introuvable : est-elle installée et Home Assistant redémarré ?";
  if (status) return `erreur ${status}`;
  return navigator.onLine === false ? "pas de connexion Internet" : "Home Assistant injoignable (adresse, HTTPS ou réglage CORS ?)";
}
function renderHa(){
  const st = store.get("haLast", null), dirty = store.get("haDirty", false);
  $("haState").innerHTML = !ha.ready() ? "Copie automatique désactivée : indique l'adresse (https://…) et le jeton."
    : st?.ok ? `<span class="ok">Dernière copie : ${new Date(st.t).toLocaleString("fr-FR", {dateStyle: "short", timeStyle: "short"})}</span>${dirty ? " · modifications en attente d'envoi" : ""}`
    : st ? `<span class="bad">Échec de la copie</span> (${esc(st.err)}) · nouvel essai à la prochaine modification ou ouverture.`
    : "Activée. La première copie partira à la prochaine modification.";
}
async function haSync(manual = false){
  if (!ha.ready() || haBusy) return false;
  haBusy = true; clearTimeout(haTimer);
  let ok = false;
  try {
    const r = await fetch(ha.endpoint(), {method: "POST", headers: ha.headers(), body: JSON.stringify(backupData())});
    if (r.ok) { ok = true; store.set("haLast", {ok: true, t: Date.now()}); store.set("haDirty", false); }
    else store.set("haLast", {ok: false, t: Date.now(), err: haExplain(null, r.status)});
  } catch (e) { store.set("haLast", {ok: false, t: Date.now(), err: haExplain(e)}); }
  haBusy = false; renderHa();
  if (manual) toast(ok ? "Copie enregistrée sur le Raspberry Pi ✓" : "Échec : " + store.get("haLast", {}).err);
  return ok;
}
store.onChange = k => {
  if (!BACKUP_KEYS.includes(k)) return;
  store.set("haDirty", true);
  if (ha.ready()) { clearTimeout(haTimer); haTimer = setTimeout(haSync, 5000); }   // regroupe les modifications rapprochées
};
// Envoi dès que l'appli passe en arrière-plan, et au démarrage s'il restait des modifications
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && store.get("haDirty", false)) haSync(); });
$("haUrl").value = store.get("haUrl", ""); $("haToken").value = store.get("haToken", "");
$("haUrl").onchange = () => { store.set("haUrl", $("haUrl").value.trim()); renderHa(); };
$("haToken").onchange = () => { store.set("haToken", $("haToken").value.trim()); renderHa(); };
$("btnHaSync").onclick = () => { if (!ha.ready()) return toast("Indique d'abord l'adresse https://… et le jeton."); haSync(true); };
$("btnHaRestore").onclick = async () => {
  if (!ha.ready()) return toast("Indique d'abord l'adresse https://… et le jeton.");
  try {
    const r = await fetch(ha.endpoint(), {headers: ha.headers()});
    if (!r.ok) return toast(r.status === 404 ? "Aucune copie sur le Pi (ou intégration absente)." : "Échec : " + haExplain(null, r.status));
    const data = await r.json();
    if (data.app !== "ma-balance") return toast("La copie reçue n'est pas une sauvegarde MyNutriScale.");
    if (!confirm(`Remplacer les données de ce téléphone par la copie du ${new Date(data.date).toLocaleString("fr-FR")} ?`)) return;
    for (const k of BACKUP_KEYS) if (k in data) store.set(k, data[k]);
    store.set("haDirty", false);
    location.reload();
  } catch (e) { toast("Échec : " + haExplain(e)); }
};
renderHa();
if (store.get("haDirty", false)) haSync();
$("btnRestore").onclick = () => $("restoreFile").click();
$("restoreFile").onchange = async () => {
  const file = $("restoreFile").files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "ma-balance") throw new Error();
    if (!confirm("Remplacer les données actuelles par celles de la sauvegarde ?")) return;
    for (const k of BACKUP_KEYS) if (k in data) store.set(k, data[k]);
    location.reload();
  } catch { toast("Ce fichier n'est pas une sauvegarde valide."); }
  $("restoreFile").value = "";
};

$("btnLabel").onclick = () => {
  const g = num($("knownWeight").value);
  if (!lastFrame) return alert("Aucune trame reçue pour l'instant.");
  if (g === null) return alert("Saisis le poids affiché par la balance.");
  labels.push({uuid: lastFrame.uuid, hex: toHex(lastFrame.bytes), grams: g});
  store.set("labels", labels); $("knownWeight").value = "";
  const c = findCandidates();
  if (c.length && distinctNonZero() >= 2 && !c.some(x => JSON.stringify(x) === JSON.stringify(decoder))) {
    decoder = c[0]; store.set("decoder", decoder);
    const v = decode(lastFrame.uuid, lastFrame.bytes); if (v !== null) current = v;
  }
  renderDecoder(); showWeight();
};
$("labels").onclick = e => { const i = e.target.closest("[data-dellabel]")?.dataset.dellabel; if (i === undefined) return; labels.splice(+i, 1); store.set("labels", labels); renderDecoder(); };
$("candidates").onclick = e => {
  const i = e.target.dataset.cand; if (i === undefined) return;
  decoder = $("candidates")._cands[+i]; store.set("decoder", decoder);
  if (lastFrame) { const v = decode(lastFrame.uuid, lastFrame.bytes); if (v !== null) current = v; }
  renderDecoder(); showWeight();
};
$("btnResetDecoder").onclick = () => {
  if (!confirm("Revenir au format intégré de la BW-SCF5 et oublier les poids associés ?")) return;
  decoder = BW_SCF5; labels = []; store.set("decoder", null); store.set("labels", []);
  renderDecoder(); showWeight();
};
$("setup").ontoggle = () => { if ($("setup").open) renderDecoder(); };
$("extraUuid").value = store.get("extraUuid", "");
$("extraUuid").onchange = () => store.set("extraUuid", $("extraUuid").value.trim());
$("btnWrite").onclick = () => writeCmd($("writeChar").value, $("writeHex").value);
$("sendOnConnect").onchange = () => store.set("initCmd", $("sendOnConnect").checked ? {uuid: $("writeChar").value, hex: $("writeHex").value} : null);
$("btnClearLog").onclick = () => { logLines.length = 0; lastLogKey = null; $("log").textContent = ""; };
$("btnCopyLog").onclick = async () => {
  const report = ["Appareil : " + (device?.name || store.get("deviceName", "?")),
    "Caractéristiques :", ...chars.map(({svc, c}) => `  ${svc} › ${c.uuid} [${["read", "write", "writeWithoutResponse", "notify", "indicate"].filter(k => c.properties[k]).join(",")}]`),
    "Poids associés :", ...labels.map(l => `  ${l.grams} g  [${shortUuid(l.uuid)}] ${l.hex}`),
    "Décodage : " + describe(decoder), "Journal :", ...logLines.map(l => "  " + l.text)].join("\n");
  try { await navigator.clipboard.writeText(report); toast("Journal copié ✓"); } catch { prompt("Copie ce texte :", report); }
};

// =====================================================================
// Démarrage
// =====================================================================
renderMeal(); renderSel(); renderUnit();
loadCiqual();
$("fullScan").checked = !!store.get("fullScan", false);
$("fullScan").onchange = () => store.set("fullScan", $("fullScan").checked);
autoStart();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("sw.js").catch(() => {});
