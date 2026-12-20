"use strict";
/* MyNutriScale — reconnaissance d'un aliment sans code-barre à partir d'une photo.
   Modèle MobileCLIP-S0 (Apple) exécuté dans le navigateur avec Transformers.js : la photo n'est envoyée nulle part.
   Le modèle compare l'image à une liste de 134 aliments courants (photo-labels.json). Les « signatures » de ces
   noms ont été calculées à l'avance : le téléphone ne télécharge que la partie « image » du modèle (~23 Mo),
   une seule fois, puis la garde en cache.
   S'appuie sur app.js, frigo.js et ticket.js (chargés avant). */

const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";
let phTarget = "meal", phModel = null, phLabels = null, phTop = [];

async function phLoadLabels(){
  if (phLabels) return phLabels;
  const d = await (await fetch("photo-labels.json")).json();
  const bin = atob(d.emb), bytes = new Int8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = (bin.charCodeAt(i) << 24) >> 24;   // octet signé
  phLabels = {model: d.model, dtype: d.dtype, dim: d.dim, labels: d.labels, emb: bytes};
  return phLabels;
}
async function phLoadModel(onProgress){
  if (phModel) return phModel;
  const L = await phLoadLabels();
  const T = await import(TRANSFORMERS_URL);
  T.env.allowLocalModels = false;                                 // modèle pris sur Hugging Face, puis gardé en cache
  const progress_callback = p => { if (p.status === "progress" && /onnx/.test(p.file || "")) onProgress(p.progress / 100); };
  const processor = await T.AutoProcessor.from_pretrained(L.model);
  const vision = await T.CLIPVisionModelWithProjection.from_pretrained(L.model, {dtype: L.dtype, progress_callback});
  phModel = {T, processor, vision};
  return phModel;
}
async function phImage(file){
  const bmp = await createImageBitmap(file, {imageOrientation: "from-image"}).catch(() => createImageBitmap(file));
  const k = Math.min(1, 512 / Math.min(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
async function phRecognize(file){
  const {T, processor, vision} = phModel, L = phLabels;
  const img = T.RawImage.fromCanvas(await phImage(file));
  const out = await vision(await processor(img));
  const e = Array.from(out.image_embeds.data); const n = Math.hypot(...e);
  const sims = L.labels.map((_, i) => { let s = 0; for (let j = 0; j < L.dim; j++) s += L.emb[i * L.dim + j] * e[j]; return s / 127 / n * 100; });
  const mx = Math.max(...sims), ex = sims.map(s => Math.exp(s - mx)), sum = ex.reduce((a, b) => a + b, 0);
  return L.labels.map((l, i) => ({name: l[0], q: l[1], p: ex[i] / sum})).sort((a, b) => b.p - a.p);
}

// ---------- Fenêtre ----------
const phMsg = t => $("phMsg").textContent = t;
function phOpen(){ $("photoSheet").hidden = false; }
function phClose(){ $("photoSheet").hidden = true; $("phChoices").innerHTML = ""; }
// Aliment Ciqual précis pour les cas où la recherche automatique se tromperait (« Beurre » → beurre de cacahuète…)
const PH_EXACT = {
  "Cerise": "Ceriser, chair et peau, sans noyau, crue", "Pêche": "Pêche, chair sans peau, sans noyau, crue (aliment moyen)",
  "Melon": "Melon cantaloup (par ex.: Charentais), chair sans peau, sans pépins, cru", "Tomate": "Tomate sans précision, crue (aliment moyen)",
  "Poivron": "Poivron, vert, jaune ou rouge, cru", "Chou": "Chou vert, cru", "Salade": "Laitue, crue", "Maïs": "Maïs doux, en épis, cuit",
  "Champignons": "Champignon de Paris ou champignon de couche, cru", "Gingembre": "Gingembre, racine fraîche",
  "Baguette": "Pain blanc (par ex. : baguette, boule…)", "Tarte": "Tarte aux fruits et crème pâtissière", "Biscuits": "Biscuit sec, sans précision",
  "Fromage râpé": "Emmental ou emmenthal, râpé", "Beurre": "Beurre ou assimilé sans précision sur la teneur en matière grasse, doux (aliment moyen)",
  "Steak haché": "Boeuf, steak haché 5% MG cru", "Farine": "Farine de blé tendre ou froment T55 (pour pains)", "Noix": "Noix, cerneau, séchée",
  "Amandes": "Amande, avec peau, sans sel ajouté", "Noisettes": "Noisette, sans sel ajouté", "Cacahuètes": "Cacahuète, sans sel ajouté",
  "Lasagnes": "Lasagnes ou canellonis à la viande (bolognaise), préemballés", "Omelette": "Omelette nature, faite maison"
};
function phFoodFor(c){
  const exact = PH_EXACT[c.name] && CIQUAL.find(f => f.name === PH_EXACT[c.name]);
  if (exact) return exact;
  return (typeof suggestFoods === "function" ? suggestFoods(c.q) : searchFoods(c.q))[0] || null;
}
async function phHandle(file){
  if (!file) return;
  phOpen();
  $("phImg").src = URL.createObjectURL(file);
  $("phChoices").innerHTML = ""; phTop = [];
  try {
    if (!phModel) {
      phMsg("Chargement de la reconnaissance d'images (environ 23 Mo, la première fois seulement)…");
      $("phBarWrap").hidden = false; $("phBar").style.width = "0%";
      await phLoadModel(p => $("phBar").style.width = Math.round(p * 100) + "%");
      $("phBarWrap").hidden = true;
    }
    phMsg("Analyse de la photo…");
    const ranked = await phRecognize(file);
    const bestAll = ranked[0];
    phTop = ranked.filter(r => r.name).slice(0, 3);
    if (!bestAll.name && bestAll.p > 0.5) phMsg("Je ne vois pas d'aliment net sur la photo. Voici les ressemblances les plus proches, sinon reprends la photo de plus près :");
    else if (phTop[0].p >= 0.6) phMsg("C'est probablement :");
    else phMsg("Plusieurs possibilités, choisis la bonne :");
    $("phChoices").innerHTML = phTop.map((c, i) => {
      const f = phFoodFor(c);
      return `<button class="ph-choice" data-ph="${i}"><span><b>${esc(c.name)}</b><small>${f ? esc(f.name) : "Pas dans la table : recherche à faire"}</small></span>`
        + `<span class="pct">${c.p >= 0.995 ? "≈ 100" : Math.max(1, Math.round(c.p * 100))} %</span></button>`;
    }).join("");
  } catch (e) {
    $("phBarWrap").hidden = true;
    phMsg(/fetch|network|Failed|import/i.test(String(e)) ? "La reconnaissance n'a pas pu se charger : il faut Internet la première fois." : "Impossible d'analyser cette photo. Reprends-la, ou cherche l'aliment à la main.");
  }
}
function phPick(c){
  const f = phFoodFor(c);
  phClose();
  if (phTarget === "fridge") { openFrForm(f, f ? "" : c.name); return; }
  if (f) { selectFood(f); toast(`${c.name} ✓ — pose-le sur la balance`); }
  else { $("foodSearch").value = c.q; $("foodSearch").focus(); renderResults(); }
}

// ---------- Événements ----------
$("btnPhoto").onclick = () => { phTarget = "meal"; $("phInput").click(); };
$("frPhoto").onclick = () => { phTarget = "fridge"; $("phInput").click(); };
$("phInput").onchange = e => { const f = e.target.files[0]; e.target.value = ""; phHandle(f); };
$("phChoices").onclick = e => { const b = e.target.closest("[data-ph]"); if (b) phPick(phTop[+b.dataset.ph]); };
$("phClose").onclick = phClose;
$("photoSheet").onclick = e => { if (e.target.id === "photoSheet") phClose(); };
$("phSearch").onclick = () => {
  const q = phTop[0]?.q || "";
  phClose();
  if (phTarget === "fridge") { $("frSearch").value = q; $("frSearch").focus(); $("frSearch").oninput(); }
  else { $("foodSearch").value = q; $("foodSearch").focus(); renderResults(); }
};
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("photoSheet").hidden) phClose(); });
