"use strict";
/* MyNutriScale — import d'un ticket de caisse dans le frigo.
   1. Photo du ticket → texte : Tesseract.js (reconnaissance de texte exécutée dans le navigateur, rien n'est envoyé).
      La bibliothèque (~3 Mo + langue française) n'est téléchargée qu'à la première utilisation, puis gardée en cache.
   2. Texte → articles : on garde les lignes « libellé … prix », on écarte totaux, paiement, remises, en-têtes.
   3. Articles → aliments : recherche dans « Mes aliments » et Ciqual (les abréviations du ticket marchent comme débuts
      de mots : « LAIT DEMI ECR » trouve « Lait demi-écrémé »). Les choix confirmés sont retenus pour les tickets suivants.
   S'appuie sur app.js et frigo.js (chargés avant). */

const TESSERACT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
let tkItems = [], tkBusy = false;
let tkMap = store.get("ticketMap", {});            // libellé du ticket normalisé → {foodId, loc, name}

// ---------- 1. Photo → texte ----------
function loadTesseract(){
  if (window.Tesseract) return Promise.resolve();
  return new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = TESSERACT_URL; s.crossOrigin = "anonymous";
    s.onload = ok; s.onerror = () => ko(new Error("chargement"));
    document.head.appendChild(s);
  });
}
// Image redressée (EXIF), mise à l'échelle, en niveaux de gris avec contraste renforcé : meilleure lecture
async function prepareImage(file){
  const bmp = await createImageBitmap(file, {imageOrientation: "from-image"}).catch(() => createImageBitmap(file));
  const scale = Math.min(2, 1800 / Math.max(bmp.width, 1));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d", {willReadFrequently: true});
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  let lo = 255, hi = 0;
  const g = new Uint8ClampedArray(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; g[j] = v; }
  const hist = new Array(256).fill(0); for (const v of g) hist[v]++;
  let acc = 0; const n = g.length;                                    // étirement entre les percentiles 2 % et 98 %
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02 && lo === 255) lo = v; if (acc > n * 0.98) { hi = v; break; } }
  const k = 255 / Math.max(1, hi - lo);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = (g[j] - lo) * k; d[i] = d[i + 1] = d[i + 2] = v; }
  ctx.putImageData(img, 0, 0);
  return c;
}
async function readImage(file){
  const prog = (msg, p) => { $("tkProgressMsg").textContent = msg; if (p != null) $("tkBar").style.width = Math.round(p * 100) + "%"; };
  prog("Préparation de la photo…", 0.02);
  const canvas = await prepareImage(file);
  prog("Chargement de la lecture de texte (la première fois seulement)…", 0.05);
  await loadTesseract();
  const worker = await Tesseract.createWorker("fra", 1, {
    logger: m => {
      if (m.status === "recognizing text") prog("Lecture du ticket…", 0.15 + m.progress * 0.85);
      else if (/load|initializ/i.test(m.status)) prog("Chargement de la langue française…", 0.05 + (m.progress || 0) * 0.1);
    }
  });
  try {
    await worker.setParameters({tessedit_pageseg_mode: "6", preserve_interword_spaces: "1"});   // bloc de texte uniforme
    const {data} = await worker.recognize(canvas);
    return data.text || "";
  } finally { await worker.terminate(); }
}

// ---------- 2. Texte → articles ----------
const SKIP = /\b(total|sous ?total|tva|t\.v\.a|carte|cb|visa|mastercard|cheque|especes|rendu|monnaie|remise|reduction|promo|bon d|fidelite|avantage|cagnotte|ticket|merci|bienvenue|caisse|caissier|siret|siren|tel|www|net a payer|a payer|paiement|montant|nb art|articles?|transaction|ouvert|euros?|taux|ht|ttc|solde|points?|sans contact|debit|credit|client|facture|commande|livraison|emporter|recu)\b/;
// Prix en fin de ligne ; tolère les petites erreurs de lecture (« 2, 30 », « 1.O5 »)
const PRICE_END = /(-?\d{1,4}\s?[.,]\s?[\dOo]{2})\s*(?:€|eur|e)?\s*[a-z0-9*]{0,2}\s*$/i;
const priceOf = s => parseFloat(s.replace(/\s/g, "").replace(/[Oo]/g, "0").replace(",", "."));
function parseReceipt(text){
  const out = [];
  for (let raw of text.split(/\r?\n/)) {
    raw = raw.replace(/\s+/g, " ").trim();
    if (!raw) continue;
    const n = norm(raw);
    // « 2 x 1,05 » sous l'article : quantité achetée
    const mult = raw.match(/^(\d{1,2})\s*[x×*]\s*\d+\s?[.,]\s?\d{2}/i);
    if (mult && out.length) { out[out.length - 1].count = +mult[1]; continue; }
    // « 0,512 kg x 3,99 €/kg » : article pesé
    const kg = raw.match(/(\d+[.,]\d{1,3})\s*kg\s*[x×*@]/i);
    if (kg && out.length && !/[a-z]{4}/i.test(raw.replace(/kg|eur/gi, ""))) { out[out.length - 1].weight = Math.round(parseFloat(kg[1].replace(",", ".")) * 1000); continue; }
    if (SKIP.test(n)) continue;
    const pm = raw.match(PRICE_END);
    if (!pm || !(priceOf(pm[1]) > 0)) continue;                         // pas de prix, ou remise
    let name = raw.slice(0, pm.index).replace(/^\d{5,}\s*/, "")          // code article en tête
      .replace(/[*€|_]+/g, " ").replace(/\s+[a-z]?$/i, "").replace(/\s+/g, " ").trim();
    if ((name.match(/[a-zà-ÿ]/gi) || []).length < 3) continue;
    if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(name)) continue;          // date / heure
    out.push({raw, name, price: priceOf(pm[1]), count: 1});
  }
  return out;
}

// Quantité lue dans le libellé : « 1L », « 500G », « 4X125G », « X6 »
function qtyFromName(name){
  const s = name.toLowerCase().replace(",", ".");
  const size = s.match(/(\d+(?:\.\d+)?)\s*(kg|g|gr|grs|l|lt|cl|ml)\b/);
  const pack = s.match(/\b(\d{1,2})\s*x\s*\d|\bx\s*(\d{1,2})\b|\b(\d{1,2})\s*x\b/);
  const n = pack ? +(pack[1] || pack[2] || pack[3]) : 1;
  if (size) {
    const v = +size[1], u = size[2];
    const [q, unit] = u === "kg" ? [v * 1000, "g"] : /^g/.test(u) ? [v, "g"] : u === "l" || u === "lt" ? [v * 1000, "ml"] : u === "cl" ? [v * 10, "ml"] : [v, "ml"];
    return {qty: Math.round(q * n), u: unit};
  }
  return {qty: n, u: "pc"};
}
const STOP = new Set(["de", "du", "des", "la", "le", "les", "au", "aux", "et", "a", "en", "ou", "x", "bio", "sach", "bte", "pqt", "barq", "lot", "pack", "fr", "ext", "plein", "air", "grappe", "vrac", "maxi", "format", "eco", "promo"]);
// Abréviations et tournures courantes des tickets
const PHRASES = [[/\bjambon blanc\b/g, "jambon cuit"], [/\bpdt\b/g, "pomme terre"], [/\bpom de terre\b/g, "pomme terre"]];
const ABBR = {nat: "nature", ecr: "ecreme", dem: "demi", ecreme: "ecreme", yt: "yaourt", yaou: "yaourt", yaourts: "yaourt", fromg: "fromage",
  jbn: "jambon", emment: "emmental", camemb: "camembert", choc: "chocolat", spag: "spaghetti", spaghettis: "spaghetti", sauc: "saucisse",
  coca: "cola", fraiche: "frais", baguet: "baguette", poul: "poulet", filt: "filet", ss: "sans", lgt: "leger", frs: "frais"};
const stem = w => w.length > 3 ? w.replace(/(s|x)$/, "") : w;
function cleanWords(name){
  let s = norm(name).replace(/\b\d+(?:[.,]\d+)?\s*(kg|g|gr|grs|l|lt|cl|ml|x)?\b/g, " ");
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  return s.split(" ").filter(w => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w)).map(w => stem(ABBR[w] || w));
}
// ---------- 3. Articles → aliments ----------
// Score adapté aux tickets : le mot principal (le 1er) doit commencer un mot de l'aliment ; on préfère les aliments
// génériques (« aliment moyen », cru, nature) et on pénalise les plats préparés qui ne sont pas sur le ticket.
const PREPARED = new Set(["farci", "farcie", "provencale", "preemballe", "preemballee", "sandwich", "panini", "pizza", "carbonara", "bolognaise",
  "sauce", "plat", "maison", "conserve", "semi", "dessert", "liqueur", "gelifie", "fume", "frit", "pane", "cuisine", "gratin", "salade", "soupe", "tarte", "quiche"]);
// Variantes précises : on ne les propose en premier que si le ticket les mentionne
const SPECIFIC = new Set(["grecque", "brebi", "chevre", "soja", "coco", "amande", "avoine", "multifruit", "lactose", "vitamine", "enrichi", "sucre", "aromatise",
  "plantain", "cassi", "allege", "light", "complet", "rayon", "fourre", "fourrage", "menthe", "praline", "fruit", "noisette", "caramel"]);
const GENERIC = /aliment moyen|sans precision|\bcrue?s?\b|\bnature\b|\bstandard\b/;
function foodWords(f){
  if (!f._w) { const raw = norm(f.name).split(" ").filter(w => w.length >= 2 && !STOP.has(w)); f._w = raw.map(stem); f._wr = raw; }
  return f._w;
}
function suggestFoods(name){
  const rw = cleanWords(name); if (!rw.length) return [];
  const rwRaw = norm(name).split(" ");                       // mots tels quels, pour récompenser l'égalité exacte
  const first = rw[0], scored = [];
  for (const f of allFoods()) {
    const fw = foodWords(f);
    const i0 = fw.findIndex(x => x.startsWith(first));
    if (i0 < 0) continue;
    let s = 10 + (i0 === 0 ? 8 : 0), matched = 1;
    if (fw[i0] === first) s += 3;                               // « jambon » plutôt que « jambonneau »
    if (rwRaw.includes(f._wr[i0])) s += 5;                      // « pates » plutôt que « pâté »
    rw.slice(1).forEach((w, k) => {
      const j = fw.findIndex(x => x.startsWith(w));
      if (j >= 0) { s += 6 + (fw[j] === w ? 1 : 0) + (k === 0 && j === i0 + 1 ? 3 : 0); matched++; }   // bonus si les mots se suivent
      else if (w.length >= 3 && (f.n || norm(f.name)).includes(w)) s += 2;
    });
    const n = f.n || norm(f.name);
    if (GENERIC.test(n)) s += 2 + (/aliment moyen/.test(n) ? 2 : 0);
    if (/\bcuit/.test(n) && !rw.some(w => w.startsWith("cuit"))) s -= 2;
    for (const w of fw) {
      if (PREPARED.has(w) && !rw.includes(w)) s -= 5;
      if (SPECIFIC.has(w) && !rw.includes(w)) s -= 3;
    }
    s -= Math.max(0, fw.length - matched) * 0.7;
    if (f.src !== "ciqual") s += 4;                            // mes aliments et produits déjà scannés d'abord
    scored.push([s, f]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 4).map(x => x[1]);
}
const PLACARD = /\b(pates riz|farines|sucres|chocolats|biscuits|confitures|huiles|condiments|epices|sels|herbes|cereales|barres|eaux|boissons|boisson alcoolisees|aides culinaires|fruits a coque|legumineuses)\b|\b(conserve|appertise|bocal|uht|pates|spaghetti|riz|farine|sucre|cafe|the|sel|poivre|huile|vinaigre|biscuit|eau|soda|cola|jus|vin|biere|chips|cereales|confiture|miel|conserve|sardines? a l huile|thon|pain|baguette|brioche|bananes?|pommes? de terre|oignons?|ail|echalotes?)\b/;
function guessLoc(name, food){
  const n = norm(name + " " + (food ? food.name + " " + (food.grp || "") : ""));
  if (/\b(surgel|congel|glace|sorbet|surg)/.test(n)) return "congel";
  if (PLACARD.test(n)) return "placard";
  return "frigo";
}
const prettyName = s => s.toLowerCase().replace(/\s+/g, " ").replace(/^./, c => c.toUpperCase());

function buildItems(lines){
  const merged = [];
  for (const l of lines) {                                     // même libellé deux fois sur le ticket : on additionne
    const m = merged.find(x => norm(x.name) === norm(l.name));
    if (m) m.count += l.count; else merged.push({...l});
  }
  return merged.map(l => {
    const key = norm(l.name), mem = tkMap[key];
    let sugg = suggestFoods(l.name);
    const memFood = mem?.foodId ? foodById(mem.foodId) : null;
    if (memFood) sugg = [memFood, ...sugg.filter(f => f.id !== memFood.id)];
    const food = mem ? memFood : sugg[0] || null;
    let {qty, u} = qtyFromName(l.name);
    if (l.weight) { qty = l.weight; u = "g"; }
    else qty = Math.round(qty * l.count * 10) / 10;
    // sans aliment reconnu (produit ménager…) : décoché par défaut
    return {on: !!food || !!mem, key, raw: l.raw, price: l.price, count: l.count, sugg, food,
      name: mem?.name || (food ? food.name : prettyName(l.name)), named: !!mem?.name,
      qty, u, loc: mem?.loc || guessLoc(l.name, food)};
  });
}

// ---------- 4. Vérification puis rangement ----------
function renderReview(){
  const n = tkItems.filter(i => i.on).length;
  $("tkSummary").textContent = tkItems.length
    ? `${tkItems.length} article${tkItems.length > 1 ? "s" : ""} trouvé${tkItems.length > 1 ? "s" : ""}. Vérifie les noms, les quantités et l'emplacement, décoche ce qui ne va pas au frigo (produits ménagers…).`
    : "Aucun article reconnu. Reprends la photo plus près et mieux éclairée, ou colle le texte du ticket.";
  $("tkList").innerHTML = tkItems.map((it, i) => `<li data-tk="${i}" class="${it.on ? "" : "off"}">
      <div class="tk-top"><input type="checkbox" data-k="on"${it.on ? " checked" : ""} aria-label="Ranger cet article">
        <input type="text" data-k="name" value="${esc(it.name)}" aria-label="Nom"></div>
      <div class="tk-raw">${esc(it.raw)}</div>
      <div class="tk-opts">
        <select class="tk-food" data-k="food" aria-label="Aliment associé">
          ${it.sugg.map(f => `<option value="${esc(f.id)}"${it.food?.id === f.id ? " selected" : ""}>${esc(f.name)}${f.brand ? " — " + esc(f.brand) : ""}</option>`).join("")}
          <option value=""${it.food ? "" : " selected"}>— Pas d'aliment associé (nom seul) —</option>
        </select>
        <select data-k="loc" aria-label="Emplacement">${Object.entries(LOCS).map(([k, v]) => `<option value="${k}"${k === it.loc ? " selected" : ""}>${v}</option>`).join("")}</select>
        <input type="number" step="any" inputmode="decimal" data-k="qty" value="${it.qty}" aria-label="Quantité">
        <select data-k="u" aria-label="Unité">${Object.entries({g: "g", ml: "ml", pc: "pièce"}).map(([k, v]) => `<option value="${k}"${k === it.u ? " selected" : ""}>${v}</option>`).join("")}</select>
      </div></li>`).join("");
  $("tkSaveLbl").textContent = n ? `Ranger ${n} produit${n > 1 ? "s" : ""}` : "Ranger";
  $("tkSave").disabled = !n;
}
function saveTicket(){
  let n = 0;
  for (const it of tkItems) {
    if (!it.on || !it.name.trim() || !(it.qty > 0)) continue;
    fridgeAdd({foodId: it.food?.id || null, foodName: it.food?.name || "", name: it.name.trim(), brand: it.food?.brand || "", qty: it.qty, u: it.u, loc: it.loc});
    tkMap[it.key] = {foodId: it.food?.id || "", loc: it.loc, name: it.named ? it.name.trim() : ""};   // retenu pour le prochain ticket
    n++;
  }
  saveFridge(); saveShopping(); store.set("ticketMap", tkMap);
  closeTicket(); renderFridge();
  toast(`${n} produit${n > 1 ? "s" : ""} rangé${n > 1 ? "s" : ""} ✓ — ajoute les dates limites en touchant chaque produit`);
}

// ---------- Panneau ----------
function showStep(step){
  $("tkStart").hidden = step !== "start"; $("tkProgress").hidden = step !== "progress"; $("tkReview").hidden = step !== "review";
}
function openTicket(){ $("tkPanel").hidden = false; showStep("start"); $("tkPanel").scrollIntoView({behavior: "smooth", block: "start"}); }
function closeTicket(){ $("tkPanel").hidden = true; tkItems = []; $("tkText").value = ""; }
function analyse(text){
  tkItems = buildItems(parseReceipt(text));
  showStep("review"); renderReview();
}
async function onPhoto(e){
  const file = e.target.files[0]; e.target.value = "";
  if (!file || tkBusy) return;
  tkBusy = true; showStep("progress");
  try { analyse(await readImage(file)); }
  catch (err) {
    showStep("start");
    toast(err.message === "chargement" ? "La lecture de texte n'a pas pu se charger : il faut Internet la première fois." : "Impossible de lire cette photo. Réessaie, ou colle le texte du ticket.");
  }
  tkBusy = false;
}

$("tkOpen").onclick = openTicket;
$("tkClose").onclick = closeTicket;
$("tkPhoto").onchange = onPhoto;
$("tkFile").onchange = onPhoto;
$("tkTextGo").onclick = () => { const t = $("tkText").value.trim(); if (!t) return toast("Colle d'abord le texte du ticket."); analyse(t); };
$("tkAgain").onclick = () => { tkItems = []; showStep("start"); };
$("tkSave").onclick = saveTicket;
const tkEdit = e => {
  const li = e.target.closest("[data-tk]"), k = e.target.dataset.k; if (!li || !k) return;
  const it = tkItems[+li.dataset.tk];
  if (k === "on") { it.on = e.target.checked; li.classList.toggle("off", !it.on); renderReview(); return; }
  if (k === "name") { it.name = e.target.value; it.named = true; return; }
  if (k === "qty") { it.qty = num(e.target.value) || 0; return; }
  if (k === "u" || k === "loc") { it[k] = e.target.value; return; }
  if (k === "food") {
    it.food = it.sugg.find(f => f.id === e.target.value) || null;
    if (!it.named) { it.name = it.food ? it.food.name : prettyName(it.raw.replace(PRICE_END, "")); li.querySelector('[data-k="name"]').value = it.name; }
  }
};
$("tkList").addEventListener("change", tkEdit);
$("tkList").addEventListener("input", e => { if (e.target.dataset.k === "name" || e.target.dataset.k === "qty") tkEdit(e); });
