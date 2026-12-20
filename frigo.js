"use strict";
/* MyNutriScale — module Frigo : stock du frigo, du congélateur et du placard, dates limites, liste de courses.
   S'appuie sur app.js (chargé avant) : store, $, esc, nf, searchFoods, foodById, selectFood, openScanner…
   Données : « balance.fridge » [{id, foodId, name, brand, qty, u: "g"|"ml"|"pc", loc, dlc: "AAAA-MM-JJ"|"", added}]
             « balance.shopping » [{id, name, done}]  — incluses dans les sauvegardes et la copie Home Assistant. */

const LOCS = {frigo: "Frigo", congel: "Congélateur", placard: "Placard"};
const UNITS = {g: "g", ml: "ml", pc: "pièce(s)"};
const SOON_DAYS = 2;                               // « à consommer vite » : aujourd'hui, demain, après-demain
let fridge = store.get("fridge", []);
let shopping = store.get("shopping", []);
let frLoc = "", frOpenId = null, frDraft = null;   // filtre d'emplacement, ligne dépliée, produit en cours d'ajout
const frUid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const saveFridge = () => store.set("fridge", fridge);
const saveShopping = () => store.set("shopping", shopping);

// ---------- Dates limites ----------
function daysLeft(dlc){
  if (!dlc) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(dlc + "T00:00:00") - t) / 86400000);
}
function dlcState(it){
  const d = daysLeft(it.dlc);
  if (d === null) return {st: "none", lbl: "Sans date limite"};
  if (d < 0) return {st: "late", lbl: `Date dépassée depuis ${-d} jour${d < -1 ? "s" : ""}`};
  if (d === 0) return {st: "soon", lbl: "À consommer aujourd'hui"};
  if (d === 1) return {st: "soon", lbl: "À consommer demain"};
  if (d <= SOON_DAYS) return {st: "soon", lbl: `Encore ${d} jours`};
  if (d <= 6) return {st: "ok", lbl: `Encore ${d} jours`};
  return {st: "ok", lbl: "Jusqu'au " + new Date(it.dlc + "T00:00:00").toLocaleDateString("fr-FR", {day: "numeric", month: "short", year: d > 300 ? "numeric" : undefined})};
}
const qtyLabel = it => it.u === "pc" ? `${nf(it.qty, it.qty % 1 ? 1 : 0)} ${it.qty > 1 ? "pièces" : "pièce"}` : `${fmtW(it.qty)} ${it.u}`;
const sortItems = list => list.slice().sort((a, b) => (a.dlc || "9999") < (b.dlc || "9999") ? -1 : (a.dlc || "9999") > (b.dlc || "9999") ? 1 : a.name.localeCompare(b.name, "fr"));

// ---------- Affichage ----------
function renderFridge(){
  const late = fridge.filter(it => dlcState(it).st === "late"), soon = fridge.filter(it => dlcState(it).st === "soon");
  $("frCount").textContent = fridge.length ? `${fridge.length} produit${fridge.length > 1 ? "s" : ""}` : "";
  $("frAlerts").innerHTML = (late.length ? `<div class="fr-alert"><b>${late.length} produit${late.length > 1 ? "s" : ""} à vérifier :</b> date dépassée (${late.slice(0, 3).map(i => esc(i.name)).join(", ")}${late.length > 3 ? "…" : ""}). Pour une DDM (« à consommer de préférence avant »), le produit reste souvent consommable.</div>` : "")
    + (soon.length ? `<div class="fr-alert soon"><b>À consommer vite :</b> ${soon.slice(0, 4).map(i => esc(i.name)).join(", ")}${soon.length > 4 ? "…" : ""}.</div>` : "");
  $("frLoc").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.loc === frLoc));
  const list = sortItems(fridge.filter(it => !frLoc || it.loc === frLoc));
  $("frList").innerHTML = list.length ? list.map(frLine).join("")
    : `<li class="empty">${fridge.length ? "Rien à cet emplacement." : "Ton frigo est vide. Ajoute tes produits ci-dessous : recherche, scan du code-barre ou saisie libre."}</li>`;
  renderShopping(); renderFridgeBadge();
}
function frLine(it){
  const s = dlcState(it), open = it.id === frOpenId, canEat = !!(it.foodId && foodById(it.foodId));
  return `<li data-frid="${it.id}"><span class="t"><b>${esc(it.name)}</b>`
    + `<small>${LOCS[it.loc] || ""}${it.brand ? " · " + esc(it.brand) : ""}</small><span class="dlc st-${s.st}">${s.lbl}</span></span>`
    + `<span class="qty">${qtyLabel(it)}</span>`
    + (open ? `<div class="fr-tools">
        <input type="number" step="any" inputmode="decimal" value="${it.qty}" data-frqty aria-label="Quantité restante"><span class="hint" style="margin:0">${UNITS[it.u]}</span>
        <button class="btn mini ghost" data-fract="qty">Mettre à jour</button>
        <select data-frmove aria-label="Déplacer" style="width:auto;padding:7px 10px">${Object.entries(LOCS).map(([k, v]) => `<option value="${k}"${k === it.loc ? " selected" : ""}>${v}</option>`).join("")}</select>
        ${canEat ? `<button class="btn mini" data-fract="eat">Peser et manger</button>` : ""}
        <button class="btn mini ghost" data-fract="done">Terminé → courses</button>
        <button class="btn mini ghost" data-fract="del">Jeter</button>
      </div>` : "")
    + `</li>`;
}
function renderFridgeBadge(){
  const n = fridge.filter(it => ["late", "soon"].includes(dlcState(it).st)).length;
  $("frBadge").hidden = !n; $("frBadge").textContent = n;
}
function renderShopping(){
  $("shopList").innerHTML = shopping.length ? shopping.map(s => `<li class="${s.done ? "done" : ""}"><label><input type="checkbox" data-shop="${s.id}"${s.done ? " checked" : ""}><span>${esc(s.name)}</span></label>`
    + `<button class="del" data-shopdel="${s.id}" aria-label="Retirer">${icon("x")}</button></li>`).join("")
    : `<li class="empty">Liste vide. Les produits terminés du frigo s'y ajoutent tout seuls.</li>`;
  $("shopClear").hidden = !shopping.some(s => s.done);
  $("shopShare").hidden = !shopping.some(s => !s.done);
}
function addToShopping(name){
  if (!name || shopping.some(s => !s.done && norm(s.name) === norm(name))) return false;
  shopping.push({id: frUid(), name, done: false}); saveShopping(); return true;
}

// ---------- Formulaire d'ajout ----------
function openFrForm(food, name = "", code = ""){
  frDraft = {food: food || null, code};
  $("frForm").hidden = false; $("frResults").innerHTML = ""; $("frSearch").value = "";
  $("frFormName").textContent = food ? food.name : "Nouveau produit";
  $("frFormSub").textContent = food ? (food.brand || food.grp || "") : "";
  $("frName").value = food ? food.name : name;
  $("frName").hidden = $("frNameLbl").hidden = !!food;
  $("frUnit").value = food ? (isLiquid(food) ? "ml" : "g") : "pc";
  const w = typeof net === "function" ? net() : null;
  $("frQty").value = food && w > 0 ? w : food ? "" : 1;
  $("frWhere").value = frLoc || "frigo";
  $("frDlc").value = "";
  $("frWeigh").hidden = !(w > 0);
  $("frForm").scrollIntoView({behavior: "smooth", block: "center"});
  (food ? $("frQty") : $("frName")).focus({preventScroll: true});
}
function closeFrForm(){ frDraft = null; $("frForm").hidden = true; }
// Range un produit (sans enregistrer : l'appelant appelle saveFridge / saveShopping)
function fridgeAdd({foodName = "", ...it}){
  it = {foodId: null, brand: "", dlc: "", ...it, added: Date.now()};
  // Même produit, même endroit, même date : on additionne
  const same = fridge.find(x => x.name === it.name && x.loc === it.loc && x.dlc === it.dlc && x.u === it.u && (x.foodId || null) === (it.foodId || null));
  if (same) same.qty = Math.round((same.qty + it.qty) * 10) / 10; else fridge.push({id: frUid(), ...it});
  // Coché sur la liste de courses s'il y était : tous les mots de l'article (« beurre doux ») se retrouvent dans le produit
  const hay = " " + norm(it.name + " " + foodName) + " ";
  for (const s of shopping) {
    const words = norm(s.name).split(" ").filter(w => w.length >= 3);
    if (!s.done && words.length && words.every(w => hay.includes(" " + w.replace(/(s|x)$/, "")))) s.done = true;
  }
}
function saveFrForm(){
  const f = frDraft?.food, name = (f ? f.name : $("frName").value).trim(), qty = num($("frQty").value);
  if (!name) return toast("Indique le nom du produit.");
  if (!(qty > 0)) return toast("Indique la quantité.");
  const it = {foodId: f?.id || null, name, brand: f?.brand || "", qty, u: $("frUnit").value, loc: $("frWhere").value, dlc: $("frDlc").value};
  fridgeAdd(it); saveFridge(); saveShopping();
  closeFrForm(); renderFridge();
  toast(`${name} rangé${it.loc === "congel" ? " au congélateur" : it.loc === "placard" ? " au placard" : " au frigo"} ✓`);
}

// ---------- Lien avec les repas : ce qui est mangé est retiré du stock ----------
window.fridgeOnMeal = (food, grams, u) => {
  if (!food || !(grams > 0)) return null;
  const items = sortItems(fridge.filter(it => it.foodId === food.id && it.u !== "pc"));   // date la plus proche d'abord
  if (!items.length) return null;
  let rest = grams; const finished = [];
  for (const it of items) {
    if (rest <= 0) break;
    const take = Math.min(it.qty, rest);
    it.qty = Math.round((it.qty - take) * 10) / 10; rest -= take;
    if (it.qty <= 1) finished.push(it);          // à 1 g / 1 ml près : c'est terminé
  }
  fridge = fridge.filter(it => !finished.includes(it));
  finished.forEach(it => addToShopping(it.name));
  saveFridge(); renderFridgeBadge();
  if (finished.length) return `${food.name} terminé, ajouté aux courses`;
  const left = items.reduce((a, it) => a + (fridge.includes(it) ? it.qty : 0), 0);
  return `reste ${fmtW(left)} ${items[0].u} dans le frigo`;
};
// Appelé par le lecteur de code-barre quand on scanne depuis l'onglet Frigo
window.fridgeFromScan = (food, name = "", code = "") => { goFridgeTab(); openFrForm(food, name, code); };

function goFridgeTab(){ document.querySelector('.tabbar button[data-tab="fridge"]').click(); }

// ---------- Événements ----------
document.querySelector('.tabbar button[data-tab="fridge"]').addEventListener("click", () => renderFridge());
$("frLoc").onclick = e => { const b = e.target.closest("[data-loc]"); if (!b) return; frLoc = b.dataset.loc; renderFridge(); };
$("frList").onclick = e => {
  const li = e.target.closest("[data-frid]"); if (!li) return;
  const it = fridge.find(x => x.id === li.dataset.frid); if (!it) return;
  const act = e.target.closest("[data-fract]")?.dataset.fract;
  if (e.target.closest(".fr-tools") && !act) return;                 // clic dans le champ ou la liste
  if (!act) { frOpenId = frOpenId === it.id ? null : it.id; renderFridge(); return; }
  if (act === "qty") {
    const q = num(li.querySelector("[data-frqty]").value);
    if (q === null || q < 0) return toast("Quantité invalide.");
    if (q === 0) { fridge = fridge.filter(x => x !== it); addToShopping(it.name); toast(`${it.name} terminé, ajouté aux courses`); }
    else { it.qty = q; toast("Quantité mise à jour ✓"); }
    saveFridge(); frOpenId = null; renderFridge();
  } else if (act === "eat") {
    const f = foodById(it.foodId); if (!f) return;
    document.querySelector('.tabbar button[data-tab="weigh"]').click();
    selectFood(f);
    toast("Pèse la portion : elle sera retirée du frigo en l'ajoutant au repas.");
  } else if (act === "done") {
    fridge = fridge.filter(x => x !== it); const added = addToShopping(it.name);
    saveFridge(); frOpenId = null; renderFridge(); toast(added ? `${it.name} ajouté à la liste de courses` : `${it.name} retiré du frigo`);
  } else if (act === "del") {
    if (!confirm(`Jeter « ${it.name} » (${qtyLabel(it)}) ?`)) return;
    fridge = fridge.filter(x => x !== it); saveFridge(); frOpenId = null; renderFridge();
  }
};
$("frList").onchange = e => {
  const sel = e.target.closest("[data-frmove]"); if (!sel) return;
  const it = fridge.find(x => x.id === e.target.closest("[data-frid]").dataset.frid); if (!it) return;
  it.loc = sel.value; saveFridge(); renderFridge(); toast(`Déplacé : ${LOCS[it.loc]}`);
};

let frSearchTimer;
$("frSearch").oninput = () => {
  clearTimeout(frSearchTimer);
  frSearchTimer = setTimeout(() => {
    const q = $("frSearch").value.trim();
    $("frResults").innerHTML = !q ? "" : (searchFoods(q).slice(0, 8).map(f => foodItem(f, `data-frfood="${esc(f.id)}"`)).join("")
      || `<li class="empty">Rien trouvé. Utilise « Saisie libre » pour l'ajouter sous ce nom.</li>`);
  }, 120);
};
$("frResults").onclick = e => { const li = e.target.closest("[data-frfood]"); if (li) openFrForm(foodById(li.dataset.frfood)); };
$("frScan").onclick = () => { scanTarget = "fridge"; openScanner(); };
$("frFree").onclick = () => openFrForm(null, $("frSearch").value.trim());
$("frFormClose").onclick = closeFrForm;
$("frSave").onclick = saveFrForm;
$("frWeigh").onclick = () => { const w = net(); if (w > 0) $("frQty").value = w; };
$("frDlcChips").onclick = e => {
  const b = e.target.closest("[data-days]"); if (!b) return;
  if (b.dataset.days === "") { $("frDlc").value = ""; return; }
  const d = new Date(); d.setDate(d.getDate() + +b.dataset.days); $("frDlc").value = localDate(d);
};

$("shopList").onchange = e => {
  const id = e.target.dataset.shop; if (!id) return;
  const s = shopping.find(x => x.id === id); if (s) { s.done = e.target.checked; saveShopping(); renderShopping(); }
};
$("shopList").onclick = e => {
  const id = e.target.closest("[data-shopdel]")?.dataset.shopdel; if (!id) return;
  shopping = shopping.filter(x => x.id !== id); saveShopping(); renderShopping();
};
const shopAddNow = () => { const n = $("shopNew").value.trim(); if (!n) return; if (!addToShopping(n)) toast("Déjà dans la liste."); $("shopNew").value = ""; renderShopping(); };
$("shopAdd").onclick = shopAddNow;
$("shopNew").onkeydown = e => { if (e.key === "Enter") shopAddNow(); };
$("shopClear").onclick = () => { shopping = shopping.filter(s => !s.done); saveShopping(); renderShopping(); };
$("shopShare").onclick = async () => {
  const text = "Liste de courses :\n" + shopping.filter(s => !s.done).map(s => "• " + s.name).join("\n");
  try {
    if (navigator.share) await navigator.share({title: "Liste de courses", text});
    else { await navigator.clipboard.writeText(text); toast("Liste copiée ✓"); }
  } catch (e) { if (e.name !== "AbortError") prompt("Copie la liste :", text); }
};

// Démarrage : pastille sur l'onglet si des produits sont à consommer vite (mise à jour chaque heure)
renderFridgeBadge();
setInterval(renderFridgeBadge, 3600000);
