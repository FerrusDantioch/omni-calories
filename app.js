/* ============================================================
   OMNI-CALORIES — logique de l'application
   Phase 1 (socle) : schéma IndexedDB complet + CRUD, écran
   journal du jour avec ajout manuel par repas.
   Phase 2 (objectifs) : objectif quotidien de calories/protéines,
   report automatique d'un jour à l'autre, barres de progression.
   Phase 3 (scanner) : lecture de code-barres à la caméra
   (html5-qrcode), recherche du produit dans le cache local puis
   sur Open Food Facts, écran de confirmation avant ajout.
   Phase 4 (OCR) : photo de l'étiquette nutritionnelle, lecture du
   texte par Tesseract.js (moteur + modèle français en local),
   extraction des valeurs par mots-clés, réutilisation de l'écran
   de confirmation de la Phase 3 pour la correction.
   Phase 5 (alertes) : bandeau in-app et notification push quand le
   total calorique du jour dépasse l'objectif de plus de
   `seuilAlerteKcal`, activation de la permission depuis le dialogue
   objectif, une seule notification par jour.
   Phase 6 (historique et finitions) : sélecteur de date pour aller
   directement à un jour passé (en plus du ◀▶ de la Phase 1), jours
   passés en lecture seule (suppression toujours possible), vue
   "Tendances" avec graphique CSS des 7 derniers jours.
   Phase 7 (confort de saisie) : aliments favoris (étoile sur chaque
   ligne du journal, liste des favoris dans la fenêtre d'ajout) ;
   quantités et valeurs à décimales, avec virgule ou point ; détail
   d'un aliment du journal (calories, protéines, glucides, lipides pour
   la quantité consommée), avec migration des anciennes lignes ;
   modification de la quantité d'un aliment déjà enregistré ;
   unité au choix, grammes ou millilitres (liquides).
   ============================================================ */

'use strict';

const $  = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function annoncer(texte) { $('#annonce').textContent = texte; }


/* ============================================================
   1. BASE DE DONNÉES — IndexedDB
   Six magasins : objectifs, produits, journal, parametres,
   recettes, hydratation (base v2).
   ============================================================ */

const BDD = {
  base: null,

  ouvrir() {
    return new Promise((resoudre, rejeter) => {
      const demande = indexedDB.open('suivi-calorique', 2);

      demande.onupgradeneeded = () => {
        const b = demande.result;

        if (!b.objectStoreNames.contains('objectifs')) {
          b.createObjectStore('objectifs', { keyPath: 'id', autoIncrement: true });
        }

        if (!b.objectStoreNames.contains('produits')) {
          const m = b.createObjectStore('produits', { keyPath: 'id', autoIncrement: true });
          m.createIndex('parCodeBarres', 'codeBarres', { unique: true });
        }

        if (!b.objectStoreNames.contains('journal')) {
          const m = b.createObjectStore('journal', { keyPath: 'id', autoIncrement: true });
          m.createIndex('parDate', 'date');
        }

        if (!b.objectStoreNames.contains('parametres')) {
          b.createObjectStore('parametres', { keyPath: 'id' });
        }

        if (!b.objectStoreNames.contains('recettes')) {
          b.createObjectStore('recettes', { keyPath: 'id', autoIncrement: true });
        }

        if (!b.objectStoreNames.contains('hydratation')) {
          b.createObjectStore('hydratation', { keyPath: 'date' });
        }
      };

      demande.onsuccess = () => {
        BDD.base = demande.result;
        BDD.base.onversionchange = () => {
          BDD.base.close();
          BDD.base = null;
        };
        resoudre(BDD.base);
      };
      demande.onerror = () => rejeter(demande.error);
    });
  },

  operation(magasin, mode, action) {
    return new Promise((resoudre, rejeter) => {
      const t = BDD.base.transaction(magasin, mode);
      const r = action(t.objectStore(magasin));
      t.oncomplete = () => resoudre(r && r.result);
      t.onerror = () => rejeter(t.error);
      t.onabort = () => rejeter(t.error || new Error('Transaction annulée'));
    });
  },

  ajouter(magasin, entree)   { return BDD.operation(magasin, 'readwrite', (m) => m.add(entree)); },
  remplacer(magasin, entree) { return BDD.operation(magasin, 'readwrite', (m) => m.put(entree)); },
  supprimer(magasin, id)     { return BDD.operation(magasin, 'readwrite', (m) => m.delete(id)); },
  tout(magasin)              { return BDD.operation(magasin, 'readonly',  (m) => m.getAll()); },
  // Enregistre plusieurs entrées d'un coup, dans une seule transaction :
  // soit tout est enregistré, soit rien (utile pour une migration).
  remplacerPlusieurs(magasin, entrees) {
    return BDD.operation(magasin, 'readwrite', (m) => { entrees.forEach((e) => m.put(e)); });
  },
  // Écrit dans plusieurs magasins dans une seule transaction (même
  // principe : tout ou rien). `action` reçoit une fonction qui donne
  // accès à un magasin par son nom.
  ecrireDansPlusieurs(magasins, action) {
    return new Promise((resoudre, rejeter) => {
      const t = BDD.base.transaction(magasins, 'readwrite');
      action((nom) => t.objectStore(nom));
      t.oncomplete = () => resoudre();
      t.onerror = () => rejeter(t.error);
      t.onabort = () => rejeter(t.error || new Error('Transaction annulée'));
    });
  },
  unePar(magasin, id)        { return BDD.operation(magasin, 'readonly',  (m) => m.get(id)); },
  parIndex(magasin, index, valeur) {
    return BDD.operation(magasin, 'readonly', (m) => m.index(index).getAll(valeur));
  }
};


/* ============================================================
   2. REPAS — constantes, utilitaires de date et de nombres
   ============================================================ */

const REPAS = [
  { id: 'petit-dejeuner', label: 'Petit-déjeuner' },
  { id: 'dejeuner',       label: 'Déjeuner' },
  { id: 'diner',          label: 'Dîner' },
  { id: 'collation',      label: 'Collation' }
];

function dateISO(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function libelleJour(iso) {
  const aujourdhui = dateISO(new Date());
  if (iso === aujourdhui) return "Aujourd'hui";
  const hier = new Date();
  hier.setDate(hier.getDate() - 1);
  if (iso === dateISO(hier)) return 'Hier';
  const demain = new Date();
  demain.setDate(demain.getDate() + 1);
  if (iso === dateISO(demain)) return 'Demain';

  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}

let jourAffiche = dateISO(new Date());


/* ---- Nombres à virgule (Phase 7) ----
   Les champs de quantité et de valeurs nutritionnelles sont des champs
   TEXTE (avec clavier numérique, `inputmode="decimal"`) plutôt que des
   champs `type="number"` : ces derniers refusent ou vident la saisie
   selon que le clavier du téléphone propose la virgule ou le point.
   On lit donc nous-mêmes le texte tapé, en acceptant les deux. */

// Transforme le texte tapé en nombre : "54,4", "54.4", " 54,4 " → 54.4.
// Renvoie NaN ("pas un nombre") pour une saisie invalide ("abc",
// "5,4,4", "-3"…). Un champ vide n'est pas un nombre non plus : c'est à
// l'appelant de décider s'il vaut 0 (champ facultatif) ou s'il manque.
function lireNombre(texte) {
  const nettoye = String(texte).replace(/\s/g, '').replace(',', '.');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(nettoye)) return NaN;
  return Number(nettoye);
}

// Écrit un nombre à la française pour l'affichage : 54.4 → "54,4".
// `decimalesMax` limite le nombre de chiffres après la virgule.
function formaterNombre(nombre, decimalesMax = 1) {
  return Number(nombre).toLocaleString('fr-FR', { maximumFractionDigits: decimalesMax });
}

// Prépare un nombre pour le placer dans un champ de saisie : virgule
// française, sans espace des milliers (qui gênerait la relecture), et
// champ vide pour une valeur inconnue (null).
function nombreVersChamp(nombre) {
  if (nombre === null || nombre === undefined || nombre === '') return '';
  return String(Math.round(Number(nombre) * 100) / 100).replace('.', ',');
}

// Vérifie les champs portant `data-nombre` d'un formulaire et leur
// attache le message d'erreur que le navigateur affichera (en bulle) au
// moment de valider. `data-nombre="quantite"` : nombre strictement
// positif ; `data-nombre="valeur"` : nombre positif ou nul. Un champ
// vide est laissé à l'attribut `required` (obligatoire ou non).
function verifierChampNombre(champ) {
  let message = '';
  if (champ.value.trim() !== '') {
    const nombre = lireNombre(champ.value);
    if (Number.isNaN(nombre)) {
      message = 'Saisissez un nombre, par exemple 54,4 (avec une virgule ou un point).';
    } else if (champ.dataset.nombre === 'quantite' && nombre <= 0) {
      message = 'La quantité doit être supérieure à 0.';
    }
  }
  champ.setCustomValidity(message);
}

function verifierChampsNombres(formulaire) {
  formulaire.querySelectorAll('input[data-nombre]').forEach(verifierChampNombre);
}

function reinitialiserValidationNombres(formulaire) {
  formulaire.querySelectorAll('input[data-nombre]').forEach((champ) => champ.setCustomValidity(''));
}

// À brancher une fois par formulaire. La vérification se fait dès la
// frappe (afin que la touche Entrée bloque avec le bon message) et au
// clic sur le bouton de validation (pour les champs pré-remplis).
function brancherVerificationNombres(formulaire) {
  formulaire.querySelector('button[type="submit"]')
    .addEventListener('click', () => verifierChampsNombres(formulaire));
  formulaire.addEventListener('input', (e) => {
    if (e.target.matches('input[data-nombre]')) verifierChampNombre(e.target);
  });
}


/* ============================================================
   3. JOURNAL — CRUD de haut niveau
   ============================================================ */

async function entreesDuJour(iso) {
  return BDD.parIndex('journal', 'parDate', iso);
}

// Calcule une valeur "pour la quantité consommée" à partir de sa valeur
// pour 100 g, arrondie au dixième (54,4 g à 539 kcal/100 g → 293,2 kcal).
// Une valeur inconnue (null) reste inconnue.
function pourQuantite(valeurPour100g, quantite) {
  if (valeurPour100g === null || valeurPour100g === undefined) return null;
  return Math.round((valeurPour100g * quantite) / 100 * 10) / 10;
}

// (Re)calcule les quatre valeurs "consommées" d'une ligne du journal à
// partir de ses valeurs pour 100 g et de sa quantité.
function calculerValeursEntree(entree) {
  const quantite = entree.quantiteGrammes;
  entree.caloriesCalculees = pourQuantite(entree.caloriesPour100g, quantite);
  entree.proteinesCalculees = pourQuantite(entree.proteinesPour100g, quantite);
  entree.glucidesCalculees = pourQuantite(entree.glucidesPour100g, quantite);
  entree.lipidesCalculees = pourQuantite(entree.lipidesPour100g, quantite);
  return entree;
}

// Construit une nouvelle ligne du journal pour le jour affiché.
// Depuis la Phase 7, chaque ligne garde une COPIE de ses valeurs pour
// 100 g (en plus des valeurs calculées) : le détail d'un aliment et la
// modification de sa quantité se calculent à partir de cette copie, et
// restent donc justes même si la fiche produit est corrigée plus tard.
//
// Liquides : avec `unite: 'ml'`, les valeurs "pour 100 g" sont en fait
// pour 100 ml (comme sur l'étiquette d'une boisson) et la quantité est
// en ml. Le calcul est exactement le même ; seuls les libellés changent.
// Le champ `quantiteGrammes` garde son nom d'origine (le renommer
// obligerait à convertir toutes les données existantes) mais contient
// donc des millilitres pour une ligne en ml.
function nouvelleEntree({ repas, produitRef, nom, quantite, unite, calories, proteines, glucides, lipides }) {
  return calculerValeursEntree({
    date: jourAffiche,
    repas,
    produitRef,
    nomAffiche: nom,
    quantiteGrammes: quantite,
    unite,
    caloriesPour100g: calories,
    proteinesPour100g: proteines,
    glucidesPour100g: glucides,
    lipidesPour100g: lipides
  });
}

// "Empreinte" d'une fiche sans code-barres : deux fiches qui ont la même
// décrivent le même aliment. Même nom (sans tenir compte des
// majuscules, des accents ni des espaces en trop), même unité et
// exactement les mêmes valeurs pour 100 g. Deux "Pain" de valeurs
// différentes (complet / blanc) restent volontairement distincts.
function empreinteAliment(p) {
  return [
    normaliser(String(p.nom).trim().replace(/\s+/g, ' ')),
    uniteDe(p),
    p.caloriesPour100g,
    p.proteinesPour100g,
    p.glucidesPour100g,
    p.lipidesPour100g
  ].join('|');
}

// Cherche une fiche existante identique (sans code-barres) à celle
// donnée ; renvoie null s'il n'y en a pas.
async function ficheIdentique(produit) {
  const empreinte = empreinteAliment(produit);
  const produits = await BDD.tout('produits');
  return produits.find((p) => !p.codeBarres && empreinteAliment(p) === empreinte) || null;
}

async function ajouterAliment({ nom, quantite, unite = 'g', calories, proteines, glucides, lipides, repas, source = 'manuel' }) {
  const produit = {
    codeBarres: null,
    nom,
    caloriesPour100g: calories,
    proteinesPour100g: proteines || 0,
    glucidesPour100g: glucides || 0,
    lipidesPour100g: lipides || 0,
    unite,
    source
  };
  // Le même aliment saisi une deuxième fois à la main réutilise sa
  // fiche au lieu d'en créer une en double (Phase 7) : il garde ainsi
  // son étoile de favori sur toutes ses lignes du journal.
  const dejaConnu = await ficheIdentique(produit);
  const idProduit = dejaConnu ? dejaConnu.id : await BDD.ajouter('produits', produit);

  await BDD.ajouter('journal', nouvelleEntree({
    repas,
    produitRef: idProduit,
    nom,
    quantite,
    unite,
    calories,
    proteines: produit.proteinesPour100g,
    glucides: produit.glucidesPour100g,
    lipides: produit.lipidesPour100g
  }));
}

async function supprimerAliment(id) {
  await BDD.supprimer('journal', id);
}

// Modifie une ligne du journal (quantité, unité, repas, nom, valeurs pour 100 g/ml).
// - Nouvelle quantité ou valeurs pour 100 : les 4 valeurs consommées
//   sont recalculées.
// - Nouvelle unité : seul le libellé change (les valeurs étaient déjà
//   données "pour 100" de l'unité voulue) ; elle est aussi retenue sur
//   la fiche produit, pour être proposée d'office la prochaine fois.
async function modifierEntree(entree, {
  quantite,
  unite,
  repas = entree.repas,
  nomAffiche = entree.nomAffiche,
  caloriesPour100g = entree.caloriesPour100g,
  proteinesPour100g = entree.proteinesPour100g,
  glucidesPour100g = entree.glucidesPour100g,
  lipidesPour100g = entree.lipidesPour100g
}) {
  const valeursModifiees =
    quantite !== entree.quantiteGrammes ||
    caloriesPour100g !== entree.caloriesPour100g ||
    proteinesPour100g !== entree.proteinesPour100g ||
    glucidesPour100g !== entree.glucidesPour100g ||
    lipidesPour100g !== entree.lipidesPour100g;

  entree.repas = repas;
  entree.nomAffiche = nomAffiche;
  entree.quantiteGrammes = quantite;
  entree.caloriesPour100g = caloriesPour100g;
  entree.proteinesPour100g = proteinesPour100g;
  entree.glucidesPour100g = glucidesPour100g;
  entree.lipidesPour100g = lipidesPour100g;

  if (valeursModifiees) {
    calculerValeursEntree(entree);
  }

  const uniteChangee = unite !== uniteDe(entree);
  entree.unite = unite;
  await BDD.remplacer('journal', entree);

  if (uniteChangee) {
    const produit = await produitDeLEntree(entree);
    if (produit) {
      produit.unite = unite;
      await BDD.remplacer('produits', produit);
    }
  }
}

// Une ligne du journal ne désigne pas sa fiche produit de la même façon
// selon l'origine de l'aliment : un produit scanné est désigné par son
// code-barres (un texte), un aliment saisi à la main ou lu sur une
// photo par le numéro de sa fiche (un nombre). Ces deux fonctions
// savent retrouver la fiche dans les deux cas.

// Retrouve la fiche d'UNE ligne (lecture directe dans la base).
async function produitDeLEntree(entree) {
  if (typeof entree.produitRef === 'number') {
    return (await BDD.unePar('produits', entree.produitRef)) || null;
  }
  if (typeof entree.produitRef === 'string') {
    const trouves = await BDD.parIndex('produits', 'parCodeBarres', entree.produitRef);
    return trouves[0] || null;
  }
  return null;
}

// Pour retrouver la fiche de BEAUCOUP de lignes d'un coup (affichage du
// journal) : à partir de la liste complète des produits, déjà lue une
// seule fois, renvoie une fonction qui fait la correspondance sans
// relire la base pour chaque ligne.
function indexerProduits(produits) {
  const parNumero = new Map();
  const parCodeBarres = new Map();
  produits.forEach((p) => {
    parNumero.set(p.id, p);
    if (p.codeBarres) parCodeBarres.set(p.codeBarres, p);
  });

  return (entree) => {
    if (typeof entree.produitRef === 'number') return parNumero.get(entree.produitRef) || null;
    return parCodeBarres.get(entree.produitRef) || null;
  };
}


/* ---- Migration des données enregistrées avant la Phase 7 ----
   Avant la Phase 7 :
   - une ligne du journal ne gardait que ses calories et ses protéines
     déjà calculées ; les glucides et lipides pour 100 g n'étaient
     enregistrés que sur la fiche produit ;
   - tout était en grammes : ni les lignes ni les fiches n'avaient de
     champ `unite`.
   Au démarrage, `migrerAnciennesDonnees` complète une fois pour toutes
   ces anciennes lignes et fiches. Les calories et protéines déjà
   enregistrées ne sont JAMAIS modifiées : les totaux des jours passés
   restent exactement les mêmes. */

// Une ligne est "ancienne" s'il lui manque un des champs de la Phase 7.
function estAncienneEntree(entree) {
  return entree.caloriesPour100g === undefined || entree.unite === undefined;
}

// Complète une ancienne ligne à partir de sa fiche produit (`produit`
// peut valoir null si la fiche est introuvable).
function completerAncienneEntree(entree, produit) {
  // Avant la Phase 7, une quantité était toujours en grammes.
  if (entree.unite === undefined) entree.unite = 'g';
  if (entree.caloriesPour100g !== undefined) return entree;

  const quantite = entree.quantiteGrammes;

  // Retrouve une valeur pour 100 g à partir de la valeur calculée de la
  // ligne (simple règle de trois), au centième près.
  const depuisLaLigne = (valeurCalculee) => (quantite > 0
    ? Math.round(((valeurCalculee || 0) * 100) / quantite * 100) / 100
    : 0);

  // Calories et protéines : la valeur de la fiche est prise si elle
  // redonne bien ce que la ligne a enregistré (cas normal). Si la fiche
  // a été corrigée depuis (ou est introuvable), on se fie à la ligne
  // elle-même, pour que le détail reste cohérent avec les totaux.
  const choisir = (valeurFiche, valeurCalculee) => (
    valeurFiche !== null && valeurFiche !== undefined && pourQuantite(valeurFiche, quantite) === valeurCalculee
      ? valeurFiche
      : depuisLaLigne(valeurCalculee)
  );

  entree.caloriesPour100g = choisir(produit && produit.caloriesPour100g, entree.caloriesCalculees);
  entree.proteinesPour100g = choisir(produit && produit.proteinesPour100g, entree.proteinesCalculees);
  // Glucides et lipides n'existent que sur la fiche : sans elle, ils
  // restent inconnus (null) plutôt qu'inventés.
  entree.glucidesPour100g = produit ? (produit.glucidesPour100g ?? null) : null;
  entree.lipidesPour100g = produit ? (produit.lipidesPour100g ?? null) : null;
  entree.glucidesCalculees = pourQuantite(entree.glucidesPour100g, quantite);
  entree.lipidesCalculees = pourQuantite(entree.lipidesPour100g, quantite);
  return entree;
}

// Complète toutes les anciennes lignes et fiches (une transaction par
// magasin). Sans effet (et rapide) quand tout est déjà à jour. Renvoie
// le nombre d'enregistrements complétés.
async function migrerAnciennesDonnees() {
  const produits = await BDD.tout('produits');

  // Lignes du journal (avant les fiches : on se sert ici des fiches
  // telles qu'elles étaient, ce qui ne change rien au résultat).
  const lignesACompleter = (await BDD.tout('journal')).filter(estAncienneEntree);
  if (lignesACompleter.length > 0) {
    const produitDe = indexerProduits(produits);
    lignesACompleter.forEach((e) => completerAncienneEntree(e, produitDe(e)));
    await BDD.remplacerPlusieurs('journal', lignesACompleter);
  }

  // Fiches produits : unité "g" pour toutes celles d'avant la Phase 7.
  const fichesACompleter = produits.filter((p) => p.unite === undefined);
  if (fichesACompleter.length > 0) {
    fichesACompleter.forEach((p) => { p.unite = 'g'; });
    await BDD.remplacerPlusieurs('produits', fichesACompleter);
  }

  const fichesFusionnees = await fusionnerFichesEnDouble();

  return lignesACompleter.length + fichesACompleter.length + fichesFusionnees;
}

// Avant la Phase 7, chaque saisie manuelle créait une nouvelle fiche,
// même pour un aliment déjà saisi à l'identique : une "Pomme" mangée
// trois fois avait trois fiches, et l'étoile de favori n'en marquait
// qu'une. On regroupe ici les fiches identiques (voir
// `empreinteAliment`) en une seule :
// - la fiche gardée est la favorite s'il y en a une, sinon la plus
//   ancienne ; elle devient favorite si l'une des autres l'était ;
// - les lignes du journal des fiches en double sont rattachées à la
//   fiche gardée (leurs valeurs, copiées dans chaque ligne, et donc les
//   totaux, ne changent pas), puis les doublons sont supprimés.
// Tout se fait dans une seule transaction. Les produits scannés (avec
// code-barres) ne sont jamais concernés : ils sont déjà uniques.
// Renvoie le nombre de fiches supprimées.
async function fusionnerFichesEnDouble() {
  const groupes = new Map();
  (await BDD.tout('produits'))
    .filter((p) => !p.codeBarres)
    .forEach((p) => {
      const empreinte = empreinteAliment(p);
      if (!groupes.has(empreinte)) groupes.set(empreinte, []);
      groupes.get(empreinte).push(p);
    });

  const fichesGardees = [];
  const doublons = new Map(); // numéro de la fiche en double → fiche gardée
  groupes.forEach((fiches) => {
    if (fiches.length < 2) return;
    fiches.sort((a, b) => (b.favori === true) - (a.favori === true) || a.id - b.id);
    const gardee = fiches[0];
    gardee.favori = fiches.some((f) => f.favori === true);
    fichesGardees.push(gardee);
    fiches.slice(1).forEach((f) => doublons.set(f.id, gardee));
  });
  if (doublons.size === 0) return 0;

  const lignesARattacher = (await BDD.tout('journal'))
    .filter((e) => typeof e.produitRef === 'number' && doublons.has(e.produitRef));
  lignesARattacher.forEach((e) => { e.produitRef = doublons.get(e.produitRef).id; });

  await BDD.ecrireDansPlusieurs(['produits', 'journal'], (magasin) => {
    fichesGardees.forEach((p) => magasin('produits').put(p));
    doublons.forEach((_gardee, id) => magasin('produits').delete(id));
    lignesARattacher.forEach((e) => magasin('journal').put(e));
  });
  return doublons.size;
}

// Lit une ligne du journal en s'assurant qu'elle est au format actuel.
// Filet de sécurité : une ligne ajoutée par une ancienne version restée
// ouverte dans un autre onglet, après la migration du démarrage, est
// complétée ici au moment où on en a besoin.
async function lireEntreeComplete(id) {
  const entree = await BDD.unePar('journal', id);
  if (!entree) return null;
  if (estAncienneEntree(entree)) {
    completerAncienneEntree(entree, await produitDeLEntree(entree));
    await BDD.remplacer('journal', entree);
  }
  return entree;
}


/* ============================================================
   4. OBJECTIFS — objectifs quotidiens de calories et de protéines
   ============================================================ */

// Renvoie la date (au format "AAAA-MM-JJ") du jour précédent celui donné.
function veilleDe(dateDeReference) {
  const d = new Date(dateDeReference + 'T00:00:00');
  d.setDate(d.getDate() - 1);
  return dateISO(d);
}

// Renvoie l'objectif actuellement en cours, c'est-à-dire celui dont la
// "dateFin" vaut encore null. Un objectif reste actif indéfiniment tant
// que l'utilisateur n'en définit pas un nouveau : il n'y a donc jamais
// plus d'un objectif avec dateFin = null en même temps.
async function objectifActifMaintenant() {
  const tousLesObjectifs = await BDD.tout('objectifs');
  return tousLesObjectifs.find((o) => o.dateFin === null) || null;
}

function objectifDansListeA(tousLesObjectifs, dateRecherchee) {
  return tousLesObjectifs.find((o) => {
    const aDejaCommence = o.dateDebut <= dateRecherchee;
    const nEstPasEncoreTermine = o.dateFin === null || dateRecherchee <= o.dateFin;
    return aDejaCommence && nEstPasEncoreTermine;
  }) || null;
}

// Renvoie l'objectif qui était en vigueur à une date donnée (format
// "AAAA-MM-JJ"). Comme les dates sont écrites "AAAA-MM-JJ", on peut les
// comparer directement avec <= et >= : l'ordre des caractères correspond
// à l'ordre chronologique.
async function objectifActifA(dateRecherchee) {
  const tousLesObjectifs = await BDD.tout('objectifs');
  return objectifDansListeA(tousLesObjectifs, dateRecherchee);
}

// Définit un nouvel objectif à partir d'aujourd'hui, en une seule
// transaction atomique (évite les doublons actifs en cas de double-clic).
// - Si un objectif actif commence déjà aujourd'hui, on le met à jour.
// - Sinon, on clôture tout objectif encore actif (dateFin = veille) et
//   on en crée un nouveau qui commence aujourd'hui.
async function definirNouvelObjectif(
  objectifCalories,
  objectifProteines,
  objectifGlucides = null,
  objectifLipides = null
) {
  const aujourdhui = dateISO(new Date());
  const veille = veilleDe(aujourdhui);

  return new Promise((resoudre, rejeter) => {
    const t = BDD.base.transaction('objectifs', 'readwrite');
    const magasin = t.objectStore('objectifs');
    const req = magasin.getAll();

    req.onsuccess = () => {
      const tous = req.result || [];
      const actifs = tous.filter((o) => o.dateFin === null);
      const memeJour = actifs.find((o) => o.dateDebut === aujourdhui);

      if (memeJour) {
        memeJour.objectifCalories = objectifCalories;
        memeJour.objectifProteines = objectifProteines;
        memeJour.objectifGlucides = objectifGlucides;
        memeJour.objectifLipides = objectifLipides;
        magasin.put(memeJour);
        actifs.filter((o) => o.id !== memeJour.id).forEach((o) => {
          o.dateFin = veille;
          magasin.put(o);
        });
        return;
      }

      actifs.forEach((o) => {
        o.dateFin = veille;
        magasin.put(o);
      });

      magasin.add({
        dateDebut: aujourdhui,
        dateFin: null,
        objectifCalories,
        objectifProteines,
        objectifGlucides,
        objectifLipides
      });
    };

    t.oncomplete = () => resoudre();
    t.onerror = () => rejeter(t.error);
    t.onabort = () => rejeter(t.error || new Error('Transaction annulée'));
  });
}


/* ============================================================
   5. AFFICHAGE — écran journal du jour
   ============================================================ */

const conteneur = $('#repas-conteneur');

function construireSections() {
  conteneur.innerHTML = REPAS.map((r) => `
    <section class="section-repas" data-repas="${r.id}">
      <div class="entete-repas">
        <h2>${r.label}</h2>
        <span class="sous-total" data-role="sous-total">0 kcal</span>
        <button type="button" class="btn-sauver-recette" data-repas="${r.id}" hidden aria-label="Enregistrer ${r.label} comme repas type" title="Enregistrer ce repas comme repas type">Repas type</button>
        <button type="button" class="btn-ajouter-repas" data-repas="${r.id}" aria-label="Ajouter un aliment à ${r.label}">+</button>
      </div>
      <ul class="liste-aliments" data-role="liste" aria-label="Aliments — ${r.label}"></ul>
    </section>
  `).join('');

  $$('.btn-ajouter-repas').forEach((b) => {
    b.addEventListener('click', () => ouvrirChoixAjout(b.dataset.repas));
  });
  $$('.btn-sauver-recette').forEach((b) => {
    b.addEventListener('click', () => ouvrirDialogueCreerRecette(b.dataset.repas));
  });
}

function ajusterMargePied() {
  const pied = $('.pied-total');
  if (!pied) return;
  const hauteur = pied.offsetHeight || 0;
  document.documentElement.style.setProperty('--hauteur-pied', `${hauteur}px`);
  if (!document.body.classList.contains('mode-tendances')) {
    document.body.style.paddingBottom = `${hauteur + 24}px`;
  }
}

window.addEventListener('resize', ajusterMargePied);

async function rafraichirEcran() {
  const aujourdhui = dateISO(new Date());
  if (jourAffiche > aujourdhui) jourAffiche = aujourdhui;
  champDate.max = aujourdhui;

  $('#btn-jour-txt').textContent = libelleJour(jourAffiche);

  // Un jour passé est consultable et corrigible, sans nouvel ajout :
  // on n'affiche les boutons "+" que pour aujourd'hui, et on empêche
  // d'avancer au-delà d'aujourd'hui.
  const estAujourdhui = jourAffiche === aujourdhui;
  $('#btn-jour-suiv').disabled = jourAffiche >= aujourdhui;
  $$('.btn-ajouter-repas').forEach((b) => { b.hidden = !estAujourdhui; });
  $('#mention-lecture-seule').hidden = estAujourdhui;

  const entrees = await entreesDuJour(jourAffiche);
  const produitDe = indexerProduits(await BDD.tout('produits'));
  let totalCaloriesJour = 0;
  let totalProteinesJour = 0;
  let totalGlucidesJour = 0;
  let totalLipidesJour = 0;

  REPAS.forEach((r) => {
    const section = conteneur.querySelector(`section[data-repas="${r.id}"]`);
    const liste = section.querySelector('[data-role="liste"]');
    const sousTotalEl = section.querySelector('[data-role="sous-total"]');
    const btnSauver = section.querySelector('.btn-sauver-recette');

    const entreesRepas = entrees
      .filter((e) => e.repas === r.id)
      .sort((a, b) => a.id - b.id);

    btnSauver.hidden = entreesRepas.length === 0;

    const sousTotal = entreesRepas.reduce((s, e) => s + e.caloriesCalculees, 0);
    sousTotalEl.textContent = `${Math.round(sousTotal)} kcal`;
    totalCaloriesJour += sousTotal;
    totalProteinesJour += entreesRepas.reduce((s, e) => s + (e.proteinesCalculees || 0), 0);
    totalGlucidesJour += entreesRepas.reduce((s, e) => s + (e.glucidesCalculees || 0), 0);
    totalLipidesJour += entreesRepas.reduce((s, e) => s + (e.lipidesCalculees || 0), 0);

    liste.innerHTML = entreesRepas.map((e) => `
      <li class="ligne-aliment" data-id="${e.id}">
        ${htmlBoutonFavori(e, produitDe(e))}
        <button type="button" class="btn-detail" data-id="${e.id}" title="Voir le détail ou modifier l'aliment">
          <span class="info">
            <span class="nom">${echapper(e.nomAffiche)}</span>
            <span class="detail">${formaterNombre(e.quantiteGrammes, 2)} ${uniteDe(e)}</span>
          </span>
          <span class="kcal">${Math.round(e.caloriesCalculees)} kcal</span>
        </button>
        <button type="button" class="btn-supprimer" data-id="${e.id}" aria-label="Supprimer ${echapper(e.nomAffiche)}">✕</button>
      </li>
    `).join('');
  });

  await afficherObjectifActif();
  await afficherHydratation();
  await afficherProgression(totalCaloriesJour, totalProteinesJour, totalGlucidesJour, totalLipidesJour, estAujourdhui);
  ajusterMargePied();
  await verifierDepassement(totalCaloriesJour, estAujourdhui);
}

// Met à jour la carte "Objectif quotidien" en haut de l'écran avec les
// valeurs de l'objectif en cours (celui qui n'a pas encore de dateFin).
async function afficherObjectifActif() {
  const objectif = await objectifActifMaintenant();
  const resume = $('#objectif-resume');

  if (!objectif) {
    resume.textContent = 'Aucun objectif défini';
    return;
  }

  const parties = [`${objectif.objectifCalories} kcal`, `${objectif.objectifProteines} g de protéines`];
  if (objectif.objectifGlucides != null) parties.push(`${objectif.objectifGlucides} g glucides`);
  if (objectif.objectifLipides != null) parties.push(`${objectif.objectifLipides} g lipides`);
  resume.textContent = parties.join(' · ');
}

// Remplit les barres de progression (calories, protéines, glucides/lipides optionnels)
// et la répartition P/G/L à partir des totaux du jour consulté.
async function afficherProgression(totalCaloriesJour, totalProteinesJour, totalGlucidesJour, totalLipidesJour, estAujourdhui) {
  const objectifDuJour = await objectifActifA(jourAffiche);

  const zoneProgression = $('#zone-progression');
  const messageSansObjectif = $('#message-sans-objectif');
  const indicateurHistorique = $('#indicateur-depassement-jour');

  if (!objectifDuJour) {
    zoneProgression.hidden = true;
    messageSansObjectif.hidden = false;
    indicateurHistorique.hidden = true;
    return;
  }

  zoneProgression.hidden = false;
  messageSansObjectif.hidden = true;

  remplirUneBarre({
    valeurActuelle: totalCaloriesJour,
    valeurObjectif: objectifDuJour.objectifCalories,
    unite: 'kcal',
    elementValeurs: $('#calories-valeurs'),
    elementRemplissage: $('#calories-remplissage'),
    alerterDepassement: true
  });

  remplirUneBarre({
    valeurActuelle: totalProteinesJour,
    valeurObjectif: objectifDuJour.objectifProteines,
    unite: 'g',
    elementValeurs: $('#proteines-valeurs'),
    elementRemplissage: $('#proteines-remplissage'),
    alerterDepassement: false
  });

  const barreGlucides = $('#barre-glucides');
  if (objectifDuJour.objectifGlucides != null) {
    barreGlucides.hidden = false;
    remplirUneBarre({
      valeurActuelle: totalGlucidesJour,
      valeurObjectif: objectifDuJour.objectifGlucides,
      unite: 'g',
      elementValeurs: $('#glucides-valeurs'),
      elementRemplissage: $('#glucides-remplissage'),
      alerterDepassement: false
    });
  } else {
    barreGlucides.hidden = true;
  }

  const barreLipides = $('#barre-lipides');
  if (objectifDuJour.objectifLipides != null) {
    barreLipides.hidden = false;
    remplirUneBarre({
      valeurActuelle: totalLipidesJour,
      valeurObjectif: objectifDuJour.objectifLipides,
      unite: 'g',
      elementValeurs: $('#lipides-valeurs'),
      elementRemplissage: $('#lipides-remplissage'),
      alerterDepassement: false
    });
  } else {
    barreLipides.hidden = true;
  }

  const repartitionEl = $('#repartition-macros');
  if (totalCaloriesJour <= 0) {
    repartitionEl.hidden = true;
  } else {
    const kcalP = totalProteinesJour * 4;
    const kcalG = totalGlucidesJour * 4;
    const kcalL = totalLipidesJour * 9;
    const sommeKcal = kcalP + kcalG + kcalL;
    const pctP = sommeKcal > 0 ? Math.round((kcalP / sommeKcal) * 100) : 0;
    const pctG = sommeKcal > 0 ? Math.round((kcalG / sommeKcal) * 100) : 0;
    const pctL = sommeKcal > 0 ? Math.round((kcalL / sommeKcal) * 100) : 0;
    repartitionEl.textContent = `P ${pctP} % · G ${pctG} % · L ${pctL} % · G : ${formaterNombre(totalGlucidesJour)} g · L : ${formaterNombre(totalLipidesJour)} g`;
    repartitionEl.hidden = false;
  }

  // Indicateur "ce jour-là" (Phase 6) : seulement pour un jour passé —
  // aujourd'hui a déjà le bandeau rouge (section 7), pas besoin des deux
  // à la fois. Contrairement au bandeau (qui utilise le seuil d'alerte),
  // ici c'est un simple constat : dépassé ou non, sans marge.
  indicateurHistorique.hidden = estAujourdhui || Math.round(totalCaloriesJour) <= objectifDuJour.objectifCalories;
}

// Met à jour une seule barre de progression (texte + largeur + couleur).
function remplirUneBarre({ valeurActuelle, valeurObjectif, unite, elementValeurs, elementRemplissage, alerterDepassement = true }) {
  elementValeurs.textContent = `${Math.round(valeurActuelle)} / ${valeurObjectif} ${unite}`;

  const pourcentage = valeurObjectif > 0
    ? Math.min(100, (valeurActuelle / valeurObjectif) * 100)
    : 0;
  elementRemplissage.style.width = `${pourcentage}%`;

  const objectifDepasse = alerterDepassement && Math.round(valeurActuelle) > valeurObjectif;
  elementRemplissage.classList.toggle('depassement', objectifDepasse);
}

// Neutralise les caractères spéciaux du HTML avant d'insérer un texte
// dans la page. Les guillemets sont traités aussi : le nom d'un produit
// (qui peut venir d'Open Food Facts, une base ouverte à tous) est également
// placé dans un attribut (aria-label="…"), où un guillemet pourrait sinon
// fermer l'attribut et y faire entrer du code.
function echapper(texte) {
  return String(texte)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const toastAnnulation = $('#toast-annulation');
const toastAnnulationTexte = $('#toast-annulation-texte');
let entreeSupprimeeEnAttente = null;
let minuteurToastAnnulation = null;

function masquerToastAnnulation() {
  clearTimeout(minuteurToastAnnulation);
  minuteurToastAnnulation = null;
  entreeSupprimeeEnAttente = null;
  toastAnnulation.hidden = true;
}

function afficherToastAnnulation(entree) {
  clearTimeout(minuteurToastAnnulation);
  entreeSupprimeeEnAttente = entree;
  toastAnnulationTexte.textContent = `${entree.nomAffiche} supprimé.`;
  toastAnnulation.hidden = false;
  minuteurToastAnnulation = setTimeout(() => {
    masquerToastAnnulation();
  }, 8000);
}

conteneur.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-supprimer');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const entree = await BDD.unePar('journal', id);
  if (!entree) return;
  await supprimerAliment(id);
  await rafraichirEcran();
  afficherToastAnnulation(entree);
  annoncer(`${entree.nomAffiche} supprimé.`);
});

$('#btn-annuler-suppression').addEventListener('click', async () => {
  if (!entreeSupprimeeEnAttente) return;
  const aRestaurer = entreeSupprimeeEnAttente;
  masquerToastAnnulation();
  await BDD.remplacer('journal', aRestaurer);
  await rafraichirEcran();
  annoncer(`${aRestaurer.nomAffiche} restauré.`);
});


/* ============================================================
   6. VUES — bascule Journal / Tendances, sélecteur de date (Phase 6)
   ============================================================ */

const vueJournal = $('#vue-journal');
const vueTendances = $('#vue-tendances');
const blocNavJour = $('#bloc-nav-jour');
const btnVueJournal = $('#btn-vue-journal');
const btnVueTendances = $('#btn-vue-tendances');

// Fait basculer entre la vue "Journal" (jour par jour, existante depuis
// la Phase 1) et la vue "Tendances" (nouvelle, Phase 6). Le bloc de
// navigation entre jours n'a de sens que pour le Journal, on le masque
// donc avec lui plutôt que de le laisser flotter au-dessus d'un
// graphique qu'il ne contrôle pas.
function basculerVue(vue) {
  const surJournal = vue === 'journal';

  vueJournal.hidden = !surJournal;
  vueTendances.hidden = surJournal;
  blocNavJour.hidden = !surJournal;
  document.body.classList.toggle('mode-tendances', !surJournal);

  btnVueJournal.setAttribute('aria-pressed', String(surJournal));
  btnVueTendances.setAttribute('aria-pressed', String(!surJournal));

  if (surJournal) {
    ajusterMargePied();
  } else {
    document.body.style.paddingBottom = '';
    rafraichirTendances();
  }
}

btnVueJournal.addEventListener('click', () => basculerVue('journal'));
btnVueTendances.addEventListener('click', () => basculerVue('tendances'));

// Sélecteur de date : replié par défaut derrière le bouton 📅, pour
// aller directement à un jour précis plutôt que de cliquer ◀ un grand
// nombre de fois. `max` empêche de choisir une date future via ce
// sélecteur (la navigation ◀▶ le permettait déjà depuis la Phase 1 —
// pas un problème introduit ici, mais pas une raison de l'encourager
// via ce nouveau sélecteur).
const champDate = $('#date-historique');
champDate.max = dateISO(new Date());

$('#btn-choisir-date').addEventListener('click', () => {
  suivreChangementDeJour();
  champDate.hidden = !champDate.hidden;
  if (!champDate.hidden) {
    champDate.value = jourAffiche;
    champDate.focus();
    if (champDate.showPicker) champDate.showPicker();
  }
});

champDate.addEventListener('change', () => {
  if (!champDate.value) return;
  const aujourdhui = dateISO(new Date());
  jourAffiche = champDate.value > aujourdhui ? aujourdhui : champDate.value;
  champDate.hidden = true;
  rafraichirEcran();
});


/* ============================================================
   7. ALERTES DE DÉPASSEMENT — bandeau in-app + notification push
   ============================================================
   Cas limites à garder en tête en lisant cette section :
   - Le dépassement n'est vérifié QUE pour le jour "aujourd'hui" :
     consulter un jour passé (navigation, section 16) n'affiche jamais
     le bandeau et ne déclenche jamais de notification pour ce jour-là
     — signaler après coup un dépassement d'un jour révolu n'aurait pas
     de sens.
   - Le calcul ne peut se faire qu'au moment où l'app est ouverte et
     qu'un recalcul a lieu (ajout/suppression, changement de jour,
     chargement) : il n'y a pas de vérification en tâche de fond sans
     action de l'utilisateur (hors de portée technique de ce projet,
     voir ARCHITECTURE.md §5).
   - Une seule notification par jour : `dateDerniereAlerteEnvoyee`
     (dans le magasin "parametres") retient la date du dernier envoi.
     Comparer cette date à celle d'aujourd'hui suffit à savoir si une
     notification a déjà été envoyée "aujourd'hui" — nul besoin d'une
     tâche planifiée à minuit pour "réinitialiser" quoi que ce soit :
     dès que la date change, la comparaison redevient naturellement
     fausse. */

const ID_PARAMETRES = 'parametres';

// Renvoie la ligne unique de paramètres, en la créant avec des valeurs
// par défaut si elle n'existe pas encore (tout premier lancement).
async function obtenirParametres() {
  const existants = await BDD.unePar('parametres', ID_PARAMETRES);
  if (existants) {
    if (existants.objectifEauMl === undefined) existants.objectifEauMl = 2000;
    return existants;
  }

  const parDefaut = {
    id: ID_PARAMETRES,
    seuilAlerteKcal: 100,
    notificationsPushActivees: false,
    dateDerniereAlerteEnvoyee: null,
    objectifEauMl: 2000
  };
  await BDD.remplacer('parametres', parDefaut);
  return parDefaut;
}

// Vérifie le dépassement du jour et met à jour le bandeau in-app en
// conséquence ; déclenche en plus une notification si les conditions
// sont réunies (voir `notifierDepassementSiBesoin`). Appelée depuis
// `rafraichirEcran` (section 5), donc à chaque ajout, suppression,
// changement de jour ou chargement de l'écran.
async function verifierDepassement(totalCaloriesJour, estAujourdhui) {
  const bandeau = $('#bandeau-depassement');

  if (!estAujourdhui) {
    bandeau.hidden = true;
    return;
  }

  const objectifDuJour = await objectifActifA(jourAffiche);
  if (!objectifDuJour) {
    bandeau.hidden = true;
    return;
  }

  const parametres = await obtenirParametres();
  const depassement = Math.round(totalCaloriesJour - objectifDuJour.objectifCalories);
  const seuilFranchi = depassement > parametres.seuilAlerteKcal;

  if (!seuilFranchi) {
    bandeau.hidden = true;
    return;
  }

  bandeau.hidden = false;
  bandeau.textContent = `Objectif dépassé de ${depassement} kcal aujourd'hui`;

  await notifierDepassementSiBesoin(depassement, parametres);
}

// Envoie la notification si l'utilisateur l'a activée et qu'aucune
// n'a encore été envoyée aujourd'hui pour un dépassement.
async function notifierDepassementSiBesoin(depassement, parametres) {
  if (!parametres.notificationsPushActivees) return;
  if (parametres.dateDerniereAlerteEnvoyee === jourAffiche) return; // déjà envoyée aujourd'hui

  const envoyee = await envoyerNotificationDepassement(depassement);
  if (!envoyee) return;

  parametres.dateDerniereAlerteEnvoyee = jourAffiche;
  await BDD.remplacer('parametres', parametres);
}

// Déclenche la notification elle-même via le Service Worker (plutôt
// que `new Notification()` directement : plus fiable pour une PWA,
// et c'est le Service Worker qui devra un jour gérer le clic dessus).
// Renvoie `true` si la notification a bien pu être affichée.
async function envoyerNotificationDepassement(depassement) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  if (!('serviceWorker' in navigator)) return false;

  try {
    const enregistrement = await navigator.serviceWorker.ready;
    await enregistrement.showNotification('Objectif calorique dépassé', {
      body: `Vous avez dépassé votre objectif de ${depassement} kcal aujourd'hui.`,
      icon: './icon-192.png',
      badge: './icon-192.png',
      // Un "tag" fixe fait remplacer une éventuelle notification déjà
      // affichée plutôt que d'en empiler une deuxième à côté.
      tag: 'depassement-calorique'
    });
    return true;
  } catch {
    return false;
  }
}


/* ============================================================
   8. DIALOGUE D'AJOUT MANUEL
   ============================================================ */

const dialogue = $('#dialogue-ajout');
const formAjout = $('#form-ajout');
let repasCible = null;

function ouvrirDialogueAjout(repasId) {
  repasCible = repasId;
  const repas = REPAS.find((r) => r.id === repasId);
  $('#dialogue-titre').textContent = `Ajouter à : ${repas.label}`;
  formAjout.reset();
  reinitialiserValidationNombres(formAjout);
  appliquerUnite(formAjout, 'g');
  dialogue.showModal();
  $('#f-nom').focus();
}

$('#btn-annuler-ajout').addEventListener('click', () => dialogue.close());
brancherVerificationNombres(formAjout);

formAjout.addEventListener('submit', async (e) => {
  verifierChampsNombres(formAjout);
  if (!formAjout.checkValidity()) {
    e.preventDefault();
    formAjout.reportValidity();
    return;
  }

  const nom = $('#f-nom').value.trim();
  const quantite = lireNombre($('#f-quantite').value);
  const calories = lireNombre($('#f-calories').value);

  if (!nom || !(quantite > 0) || Number.isNaN(calories)) {
    e.preventDefault();
    return;
  }

  await ajouterAliment({
    nom,
    quantite,
    unite: formAjout.elements.unite.value,
    calories,
    // Champs facultatifs : vides (NaN) → 0.
    proteines: lireNombre($('#f-proteines').value) || 0,
    glucides: lireNombre($('#f-glucides').value) || 0,
    lipides: lireNombre($('#f-lipides').value) || 0,
    repas: repasCible
  });

  await rafraichirEcran();
  annoncer(`${nom} ajouté.`);
});


/* ============================================================
   9. CHOIX DU MODE D'AJOUT — catalogue, favoris, repas types, scanner, photo, manuel
   ============================================================ */

const dialogueChoix = $('#dialogue-choix-ajout');
const champRechercheCatalogue = $('#recherche-catalogue');
const listeCatalogue = $('#liste-catalogue');
const messageCatalogueVide = $('#catalogue-vide');
let produitsCatalogueEnMemoire = [];

function afficherResultatsCatalogue() {
  const requete = normaliser(champRechercheCatalogue.value.trim());
  if (!requete) {
    listeCatalogue.innerHTML = '';
    listeCatalogue.hidden = true;
    messageCatalogueVide.hidden = true;
    return;
  }

  const correspondances = produitsCatalogueEnMemoire
    .filter((p) => normaliser(p.nom).includes(requete))
    .slice(0, 12);

  if (correspondances.length === 0) {
    listeCatalogue.innerHTML = '';
    listeCatalogue.hidden = true;
    messageCatalogueVide.hidden = false;
    return;
  }

  messageCatalogueVide.hidden = true;
  listeCatalogue.hidden = false;
  listeCatalogue.innerHTML = correspondances.map((p) => `
    <li class="ligne-catalogue">
      <button type="button" class="btn-choisir-catalogue" data-id="${p.id}">
        <span class="nom">${p.favori ? '★ ' : ''}${echapper(p.nom)}</span>
        <span class="detail">${formaterNombre(p.caloriesPour100g)} kcal / 100 ${uniteDe(p)}</span>
      </button>
    </li>
  `).join('');
}

champRechercheCatalogue.addEventListener('input', afficherResultatsCatalogue);

listeCatalogue.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-choisir-catalogue');
  if (!btn) return;
  const produit = await BDD.unePar('produits', Number(btn.dataset.id));
  if (!produit) return;
  dialogueChoix.close();
  ouvrirConfirmation(produit, 'Depuis votre catalogue — valeurs modifiables avant l\'ajout');
  $('#c-quantite').focus();
  $('#c-quantite').select();
});

// Ouvre le petit menu affiché quand on appuie sur le "+" d'un repas :
// c'est à partir de là que l'utilisateur choisit comment renseigner
// l'aliment. `repasCible` (déclaré section 8) est réutilisé par tous
// les chemins possibles (catalogue, favori, repas type, copie, scanner, photo, manuel).
async function ouvrirChoixAjout(repasId) {
  suivreChangementDeJour(); // l'écran est peut-être resté allumé après minuit
  repasCible = repasId;

  champRechercheCatalogue.value = '';
  listeCatalogue.innerHTML = '';
  listeCatalogue.hidden = true;
  messageCatalogueVide.hidden = true;

  produitsCatalogueEnMemoire = (await BDD.tout('produits'))
    .sort((a, b) => (b.favori === true) - (a.favori === true) || a.nom.localeCompare(b.nom, 'fr'));

  await Promise.all([
    afficherFavoris(),
    afficherRecettesChoix(),
    mettreAJourResumeCopierHier()
  ]);

  // Deux appuis rapides sur "+" : la fenêtre est peut-être déjà ouverte.
  if (!dialogueChoix.open) dialogueChoix.showModal();
}

$('#btn-annuler-choix').addEventListener('click', () => dialogueChoix.close());

$('#btn-gerer-recettes').addEventListener('click', async () => {
  dialogueChoix.close();
  await ouvrirDialogueRecettes(repasCible);
});

$('#btn-choix-copier-repas').addEventListener('click', async () => {
  dialogueChoix.close();
  await ouvrirDialogueCopierRepas(repasCible);
});

$('#btn-choix-manuel').addEventListener('click', () => {
  dialogueChoix.close();
  ouvrirDialogueAjout(repasCible);
});

$('#btn-choix-scanner').addEventListener('click', () => {
  dialogueChoix.close();
  ouvrirScanner();
});

// Le bouton "Photo de l'étiquette" est câblé section 13 (OCR), avec le
// reste de la logique Tesseract.js.


/* ============================================================
   10. SCANNER DE CODE-BARRES — lecture caméra via html5-qrcode
   ============================================================ */

const dialogueScanner = $('#dialogue-scanner');
const etatScanner = $('#scanner-etat');
const zoneErreurScanner = $('#scanner-erreur');
const texteErreurScanner = $('#scanner-erreur-texte');

// Formats de codes-barres recherchés : les deux formats courants sur
// les emballages alimentaires (EAN-13 en Europe, UPC-A en Amérique du
// Nord). Restreindre les formats accélère la détection.
const FORMATS_CODE_BARRES = [
  Html5QrcodeSupportedFormats.EAN_13,
  Html5QrcodeSupportedFormats.EAN_8,
  Html5QrcodeSupportedFormats.UPC_A,
  Html5QrcodeSupportedFormats.UPC_E
];

// Instance de lecteur créée une seule fois puis réutilisée d'un scan
// à l'autre (start()/stop() peuvent être appelés plusieurs fois sur
// la même instance).
let lecteurCodeBarres = null;

// Empêche de traiter deux fois le même code-barres si la caméra livre
// encore une ou deux images avant que stop() ait pris effet.
let codeBarresDejaTraite = false;
let controleurRechercheProduit = null;

function ouvrirScanner() {
  codeBarresDejaTraite = false;
  zoneErreurScanner.hidden = true;
  etatScanner.textContent = 'Démarrage de la caméra…';
  dialogueScanner.showModal();
  demarrerLectureCodeBarres();
}

async function demarrerLectureCodeBarres() {
  if (!lecteurCodeBarres) {
    lecteurCodeBarres = new Html5Qrcode('lecteur-scanner');
  }

  try {
    await lecteurCodeBarres.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 260, height: 160 }, formatsToSupport: FORMATS_CODE_BARRES },
      (codeBarresLu) => surCodeBarresDetecte(codeBarresLu),
      () => { /* aucun code-barres détecté sur cette image : normal en lecture continue, on ignore */ }
    );
    if (!dialogueScanner.open) {
      await arreterLectureCodeBarres();
      return;
    }
    etatScanner.textContent = 'Visez le code-barres…';
  } catch (erreur) {
    if (!dialogueScanner.open) return;
    afficherErreurScanner(messageErreurCamera(erreur));
  }
}

async function arreterLectureCodeBarres() {
  if (lecteurCodeBarres && lecteurCodeBarres.isScanning) {
    try {
      await lecteurCodeBarres.stop();
    } catch {
      /* déjà arrêtée : rien à faire */
    }
  }
}

// Construit un message d'erreur compréhensible selon la cause probable
// de l'échec d'accès à la caméra. Le navigateur transmet parfois
// l'exception d'origine (DOMException) : on s'appuie sur son "name"
// quand il est disponible, avec un message générique en repli sinon.
function messageErreurCamera(erreur) {
  const nom = erreur && erreur.name;

  if (nom === 'NotAllowedError' || nom === 'PermissionDeniedError') {
    return "Accès à la caméra refusé. Le scanner en a besoin pour lire le code-barres de l'emballage : autorisez la caméra pour ce site dans les paramètres de votre navigateur, ou utilisez la saisie manuelle.";
  }
  if (nom === 'NotFoundError' || nom === 'OverconstrainedError') {
    return "Aucune caméra arrière détectée sur cet appareil. Utilisez la saisie manuelle.";
  }
  return "Impossible d'accéder à la caméra (peut-être utilisée par une autre application). Réessayez, ou utilisez la saisie manuelle.";
}

function afficherErreurScanner(message) {
  etatScanner.textContent = '';
  texteErreurScanner.textContent = message;
  zoneErreurScanner.hidden = false;
}

async function surCodeBarresDetecte(codeBarres) {
  if (codeBarresDejaTraite) return;
  codeBarresDejaTraite = true;

  await arreterLectureCodeBarres();
  $('#lecteur-scanner').innerHTML = '';
  await traiterCodeBarres(codeBarres);
}

$('#btn-scanner-reessayer').addEventListener('click', () => {
  zoneErreurScanner.hidden = true;
  codeBarresDejaTraite = false;
  etatScanner.textContent = 'Démarrage de la caméra…';
  demarrerLectureCodeBarres();
});

$('#btn-scanner-saisie-manuelle').addEventListener('click', async () => {
  await arreterLectureCodeBarres();
  dialogueScanner.close();
  ouvrirDialogueAjout(repasCible);
});

$('#btn-annuler-scanner').addEventListener('click', async () => {
  await arreterLectureCodeBarres();
  dialogueScanner.close();
});

// Filet de sécurité : si la boîte de dialogue se ferme par un autre
// chemin que les boutons ci-dessus (touche Échap, par exemple), on
// coupe la caméra et toute requête Open Food Facts en cours.
dialogueScanner.addEventListener('close', () => {
  if (controleurRechercheProduit) {
    controleurRechercheProduit.abort();
    controleurRechercheProduit = null;
  }
  arreterLectureCodeBarres();
});


/* ============================================================
   11. RECHERCHE PRODUIT — cache local puis Open Food Facts
   ============================================================ */

const URL_OPEN_FOOD_FACTS = 'https://world.openfoodfacts.org/api/v2/product/';
const DELAI_MAX_RECHERCHE_MS = 12000;

function nombreNutriment(valeur) {
  if (valeur === null || valeur === undefined || valeur === '') return 0;
  const n = Number(valeur);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// Certaines fiches n'indiquent l'énergie qu'en kilojoules (kJ). Plutôt que
// d'afficher 0 kcal (qu'on risquerait de valider sans le voir), on convertit :
// 1 kcal = 4,184 kJ. "energy_100g" est lui aussi exprimé en kJ.
function caloriesDepuisNutriments(n) {
  const kcal = Number(n['energy-kcal_100g']);
  if (n['energy-kcal_100g'] != null && Number.isFinite(kcal) && kcal >= 0) return kcal;
  const kj = Number(n['energy-kj_100g'] ?? n['energy_100g']);
  return Number.isFinite(kj) && kj > 0 ? Math.round(kj / 4.184) : 0;
}

// Devine si un produit d'Open Food Facts est un liquide, pour proposer
// "ml" d'office à l'écran de confirmation (où l'utilisateur peut
// toujours changer). Deux indices : l'unité de la contenance
// (`product_quantity_unit`, "ml" pour une boisson) ou, à défaut, la
// contenance écrite sur l'emballage (`quantity`, ex. "33 cl", "1,5 L").
function uniteDepuisOpenFoodFacts(p) {
  if (String(p.product_quantity_unit || '').toLowerCase() === 'ml') return 'ml';
  return /\d\s*(ml|cl|dl|l|litres?)\b/i.test(String(p.quantity || '')) ? 'ml' : 'g';
}

// Recherche un produit à partir de son code-barres :
// 1. D'abord dans le cache local (magasin "produits"), pour éviter
//    une requête réseau si ce produit a déjà été scanné auparavant.
// 2. Sinon, interroge Open Food Facts (délai max 12 s) et met le
//    résultat en cache pour la prochaine fois.
// En cas d'échec, lève une erreur portant un champ "type" ('reseau',
// 'non-trouve' ou 'annule') pour que l'appelant adapte l'affichage.
async function rechercherProduit(codeBarres, signalAnnulation = null) {
  const dejaEnCache = await BDD.parIndex('produits', 'parCodeBarres', codeBarres);
  if (dejaEnCache.length > 0) {
    return { produit: dejaEnCache[0], depuisCache: true };
  }

  const controleur = new AbortController();
  const minuterie = setTimeout(() => controleur.abort(), DELAI_MAX_RECHERCHE_MS);
  let annuleParUtilisateur = false;
  const surAnnulation = () => {
    annuleParUtilisateur = true;
    controleur.abort();
  };
  if (signalAnnulation) {
    if (signalAnnulation.aborted) surAnnulation();
    else signalAnnulation.addEventListener('abort', surAnnulation, { once: true });
  }

  let reponse;
  try {
    reponse = await fetch(`${URL_OPEN_FOOD_FACTS}${encodeURIComponent(codeBarres)}.json`, { signal: controleur.signal });
  } catch {
    throw { type: annuleParUtilisateur ? 'annule' : 'reseau' };
  } finally {
    clearTimeout(minuterie);
    if (signalAnnulation) signalAnnulation.removeEventListener('abort', surAnnulation);
  }

  // L'API v2 répond par une erreur 404 quand le code-barres est inconnu :
  // c'est un produit introuvable, pas un problème de connexion.
  if (reponse.status === 404) throw { type: 'non-trouve' };
  if (!reponse.ok) throw { type: 'reseau' };

  const donnees = await reponse.json();
  // status === 0 : code-barres inconnu d'Open Food Facts (pas une
  // erreur réseau — la requête a bien abouti, le produit n'existe
  // simplement pas dans leur base).
  if (donnees.status === 0 || !donnees.product) throw { type: 'non-trouve' };

  const p = donnees.product;
  const n = p.nutriments || {};
  const produit = {
    codeBarres,
    // Le nom en français d'abord, quand il existe.
    nom: p.product_name_fr || p.product_name || 'Produit sans nom',
    // Certains produits n'ont pas toutes leurs valeurs renseignées sur
    // Open Food Facts (base communautaire) : 0 par défaut, mais reste
    // modifiable par l'utilisateur à l'écran de confirmation.
    caloriesPour100g: caloriesDepuisNutriments(n),
    proteinesPour100g: nombreNutriment(n['proteins_100g']),
    glucidesPour100g: nombreNutriment(n['carbohydrates_100g']),
    lipidesPour100g: nombreNutriment(n['fat_100g']),
    unite: uniteDepuisOpenFoodFacts(p),
    source: 'openfoodfacts'
  };

  const idProduit = await BDD.ajouter('produits', produit);
  produit.id = idProduit;
  return { produit, depuisCache: false };
}

// Enchaîne la recherche du produit après une lecture de code-barres
// réussie (affichée dans la même boîte de dialogue que le scanner, le
// temps de la requête), puis ouvre l'écran de confirmation ou affiche
// l'erreur correspondante.
async function traiterCodeBarres(codeBarres) {
  etatScanner.textContent = 'Recherche du produit…';
  if (controleurRechercheProduit) controleurRechercheProduit.abort();
  controleurRechercheProduit = new AbortController();

  try {
    const { produit, depuisCache } = await rechercherProduit(codeBarres, controleurRechercheProduit.signal);
    controleurRechercheProduit = null;
    if (!dialogueScanner.open) return;
    dialogueScanner.close();
    ouvrirConfirmation(produit, depuisCache
      ? 'Produit déjà scanné précédemment (depuis le cache local)'
      : 'Produit trouvé sur Open Food Facts');
  } catch (erreur) {
    controleurRechercheProduit = null;
    if (!dialogueScanner.open || (erreur && erreur.type === 'annule')) return;
    if (erreur && erreur.type === 'reseau') {
      afficherErreurScanner("Pas de connexion internet ou délai dépassé : impossible de vérifier ce produit sur Open Food Facts. Réessayez une fois connecté, ou passez à la saisie manuelle.");
    } else if (erreur && erreur.type === 'non-trouve') {
      afficherErreurScanner("Ce produit n'est pas encore répertorié sur Open Food Facts. Passez à la saisie manuelle en attendant.");
    } else {
      afficherErreurScanner('Une erreur inattendue est survenue lors de la recherche du produit. Réessayez, ou passez à la saisie manuelle.');
    }
  }
}


/* ============================================================
   12. CONFIRMATION POST-SCAN
   ============================================================ */

const dialogueConfirmation = $('#dialogue-confirmation');
const formConfirmation = $('#form-confirmation');

// Produit actuellement affiché dans l'écran de confirmation (retenu
// pour connaître son id et son code-barres au moment de la validation).
// Reste `null` quand la confirmation vient de l'OCR (section 13) plutôt
// que du scanner ou des favoris : il n'y a alors pas encore de produit
// existant à mettre à jour, il faudra en créer un nouveau à la validation.
let produitEnConfirmation = null;

// Pré-remplit l'écran de confirmation avec les valeurs d'un produit
// déjà connu (scanné, ou choisi dans les favoris) ; tous les champs
// restent modifiables par l'utilisateur avant l'ajout définitif au
// journal. `origine` est la petite phrase affichée sous le titre.
function ouvrirConfirmation(produit, origine) {
  produitEnConfirmation = produit;
  reinitialiserValidationNombres(formConfirmation);

  $('#confirmation-origine').textContent = origine;

  $('#c-nom').value = produit.nom;
  $('#c-calories').value = nombreVersChamp(produit.caloriesPour100g);
  $('#c-proteines').value = nombreVersChamp(produit.proteinesPour100g);
  $('#c-glucides').value = nombreVersChamp(produit.glucidesPour100g);
  $('#c-lipides').value = nombreVersChamp(produit.lipidesPour100g);
  $('#c-quantite').value = 100;
  $('#c-repas').value = repasCible;
  appliquerUnite(formConfirmation, uniteDe(produit));

  mettreAJourCalculConfirmation();
  dialogueConfirmation.showModal();
  $('#c-nom').focus();
}

// Recalcule "calories et protéines pour la quantité saisie" à chaque
// frappe, à partir des valeurs pour 100 g actuellement dans le
// formulaire (elles peuvent avoir été corrigées par l'utilisateur).
function mettreAJourCalculConfirmation() {
  const quantite = lireNombre($('#c-quantite').value) || 0;
  const calories = lireNombre($('#c-calories').value) || 0;
  const proteines = lireNombre($('#c-proteines').value) || 0;

  $('#confirmation-calories-calc').textContent = `${formaterNombre(pourQuantite(calories, quantite))} kcal`;
  $('#confirmation-proteines-calc').textContent = `${formaterNombre(pourQuantite(proteines, quantite))} g`;
}

['c-quantite', 'c-calories', 'c-proteines'].forEach((id) => {
  $('#' + id).addEventListener('input', mettreAJourCalculConfirmation);
});

$('#btn-annuler-confirmation').addEventListener('click', () => dialogueConfirmation.close());
brancherVerificationNombres(formConfirmation);

// Ajoute au journal un aliment dont la fiche existe déjà : produit
// identifié via le scanner, ou choisi dans les favoris. Contrairement
// à l'ajout manuel (qui crée toujours un nouveau produit "manuel"),
// on met ici à jour la fiche existante plutôt que d'en créer un
// doublon — utile si l'utilisateur vient de corriger une valeur
// erronée à l'écran de confirmation. Le reste de la fiche (code-barres,
// origine, marque "favori") est recopié tel quel grâce à `...produit` :
// sans cela, valider un produit lui ferait perdre sa place dans les favoris.
async function ajouterAlimentConnu({ produit, nom, quantite, unite, calories, proteines, glucides, lipides, repas }) {
  await BDD.remplacer('produits', {
    ...produit,
    nom,
    caloriesPour100g: calories,
    proteinesPour100g: proteines,
    glucidesPour100g: glucides,
    lipidesPour100g: lipides,
    unite
  });

  await BDD.ajouter('journal', nouvelleEntree({
    repas,
    // Un produit scanné reste désigné par son code-barres (comme depuis
    // la Phase 3) ; une fiche sans code-barres (favori saisi à la main
    // ou lu sur une photo) par son numéro.
    produitRef: produit.codeBarres ?? produit.id,
    nom,
    quantite,
    unite,
    calories,
    proteines,
    glucides,
    lipides
  }));
}

formConfirmation.addEventListener('submit', async (e) => {
  verifierChampsNombres(formConfirmation);
  if (!formConfirmation.checkValidity()) {
    e.preventDefault();
    formConfirmation.reportValidity();
    return;
  }

  const nom = $('#c-nom').value.trim();
  const quantite = lireNombre($('#c-quantite').value);
  const calories = lireNombre($('#c-calories').value);

  if (!nom || !(quantite > 0) || Number.isNaN(calories)) {
    e.preventDefault();
    return;
  }

  const valeursCommunes = {
    nom,
    quantite,
    calories,
    proteines: lireNombre($('#c-proteines').value) || 0,
    glucides: lireNombre($('#c-glucides').value) || 0,
    lipides: lireNombre($('#c-lipides').value) || 0,
    unite: formConfirmation.elements.unite.value,
    repas: $('#c-repas').value
  };

  if (produitEnConfirmation) {
    // Produit déjà connu (scanner ou favoris) : on met à jour
    // l'enregistrement existant plutôt que d'en créer un doublon.
    await ajouterAlimentConnu({ ...valeursCommunes, produit: produitEnConfirmation });
  } else {
    // Confirmation venue de l'OCR (section 13) : aucun produit existant,
    // on en crée un nouveau comme pour un ajout manuel.
    await ajouterAliment({ ...valeursCommunes, source: 'ocr' });
  }

  await rafraichirEcran();
  annoncer(`${nom} ajouté.`);
});


/* ============================================================
   13. PHOTO DE L'ÉTIQUETTE — OCR via Tesseract.js
   ============================================================
   Contrairement au scanner (Phase 3, lecture caméra en continu),
   l'OCR se fait sur UNE photo fixe : plus simple à intégrer, et
   suffisant pour une étiquette qui ne bouge pas. On utilise pour
   cela un <input type="file" capture="environment">, qui ouvre
   directement l'appareil photo sur mobile. */

const entreePhotoEtiquette = $('#entree-photo-etiquette');
const dialogueOcr = $('#dialogue-ocr');
const etatOcr = $('#ocr-etat');
const barreProgressionOcr = $('#ocr-barre-progression');
const zoneErreurOcr = $('#ocr-erreur');
const texteErreurOcr = $('#ocr-erreur-texte');

// Durée maximale accordée à l'ANALYSE d'une photo avant d'abandonner
// (évite de laisser l'utilisateur bloqué sans retour si le traitement
// s'éternise sur un appareil lent). Le tout premier téléchargement du
// moteur et du modèle de langue (voir plus bas) n'est volontairement
// pas concerné par ce délai : il peut légitimement prendre plus de
// temps sur une connexion lente, et ne se reproduit qu'une seule fois.
const DELAI_MAX_ANALYSE_OCR_MS = 30000;

// Worker Tesseract.js, créé une seule fois puis réutilisé d'une photo
// à l'autre (le créer a un coût : chargement du moteur WebAssembly et
// du modèle de langue française — voir `obtenirTravailleurOcr`).
let travailleurOcr = null;
let ocrEnCours = false;

// Traduction (approximative) des statuts internes de Tesseract.js
// affichés pendant le chargement, pour que l'utilisateur comprenne ce
// qui se passe la première fois (téléchargement du modèle) plutôt que
// de voir un texte figé plusieurs secondes.
const LIBELLES_ETAPES_OCR = {
  'loading tesseract core': 'Chargement du moteur de reconnaissance…',
  'initializing tesseract': 'Initialisation…',
  'loading language traineddata': 'Téléchargement du modèle de français (une seule fois, réutilisé ensuite hors connexion)…',
  'initializing api': 'Initialisation…',
  'recognizing text': 'Analyse de la photo…'
};

$('#btn-choix-photo').addEventListener('click', () => {
  dialogueChoix.close();
  entreePhotoEtiquette.click();
});

entreePhotoEtiquette.addEventListener('change', async () => {
  const fichier = entreePhotoEtiquette.files[0];
  entreePhotoEtiquette.value = ''; // permet de reprendre la même photo une deuxième fois si besoin
  if (fichier) await analyserPhotoEtiquette(fichier);
});

// Crée le worker Tesseract.js au premier besoin. Les chemins pointent
// vers les copies locales dans lib/tesseract/ (pas de CDN — cohérent
// avec html5-qrcode en Phase 3). On calcule des URL absolues plutôt
// que relatives : le worker s'exécute dans un contexte séparé (via une
// URL "blob:") où un chemin relatif peut se résoudre différemment
// selon le navigateur.
function urlAbsolue(cheminRelatif) {
  return new URL(cheminRelatif, document.baseURI).href;
}

async function obtenirTravailleurOcr() {
  if (!travailleurOcr) {
    travailleurOcr = await Tesseract.createWorker('fra', Tesseract.OEM.LSTM_ONLY, {
      workerPath: urlAbsolue('./lib/tesseract/worker.min.js'),
      // Un seul fichier core (sans détection SIMD automatique) : un peu
      // moins rapide sur les appareils récents, mais garanti de
      // fonctionner partout et beaucoup plus simple à mettre en cache
      // intégralement pour l'usage hors-ligne (un seul fichier à
      // télécharger plutôt que plusieurs variantes possibles).
      corePath: urlAbsolue('./lib/tesseract/tesseract-core-lstm.wasm.js'),
      langPath: urlAbsolue('./lib/tesseract/lang-data'),
      logger: (m) => {
        etatOcr.textContent = LIBELLES_ETAPES_OCR[m.status] || etatOcr.textContent;
        if (m.status === 'recognizing text') {
          barreProgressionOcr.style.width = `${Math.round(m.progress * 100)}%`;
        }
      }
    });
  }
  return travailleurOcr;
}

async function terminerTravailleurOcr() {
  if (travailleurOcr) {
    try {
      await travailleurOcr.terminate();
    } catch {
      /* déjà arrêté : rien à faire */
    }
    travailleurOcr = null;
  }
}

function avecDelaiMax(promesse, ms) {
  let minuterie;
  const delai = new Promise((_resoudre, rejeter) => {
    minuterie = setTimeout(() => rejeter({ type: 'delai-depasse' }), ms);
  });
  return Promise.race([promesse, delai]).finally(() => clearTimeout(minuterie));
}

// Réduit une photo trop grande (12–50 MP sur téléphone) à 1600 px max :
// accélère nettement la lecture Tesseract et limite la mémoire utilisée.
async function redimensionnerImageOcr(fichier, maxCote = 1600) {
  if (typeof createImageBitmap !== 'function') return fichier;
  let bitmap;
  try {
    bitmap = await createImageBitmap(fichier);
    const plusGrandCote = Math.max(bitmap.width, bitmap.height);
    if (plusGrandCote <= maxCote) return fichier;
    const echelle = maxCote / plusGrandCote;
    const toile = document.createElement('canvas');
    toile.width = Math.round(bitmap.width * echelle);
    toile.height = Math.round(bitmap.height * echelle);
    const ctx = toile.getContext('2d');
    if (!ctx) return fichier;
    ctx.drawImage(bitmap, 0, 0, toile.width, toile.height);
    const blob = await new Promise((resoudre) => toile.toBlob(resoudre, 'image/jpeg', 0.9));
    return blob || fichier;
  } catch {
    return fichier;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
  }
}

function afficherErreurOcr(message) {
  etatOcr.textContent = '';
  texteErreurOcr.textContent = message;
  zoneErreurOcr.hidden = false;
}

async function analyserPhotoEtiquette(fichier) {
  zoneErreurOcr.hidden = true;
  barreProgressionOcr.style.width = '0%';
  etatOcr.textContent = 'Préparation…';
  dialogueOcr.showModal();

  if (!travailleurOcr && !navigator.onLine) {
    afficherErreurOcr("La première analyse d'étiquette nécessite une connexion internet pour télécharger le moteur de lecture (environ 4,7 Mo, utilisé ensuite hors ligne). Passez à la saisie manuelle en attendant.");
    return;
  }

  ocrEnCours = true;
  try {
    const imagePreparee = await redimensionnerImageOcr(fichier);
    if (!dialogueOcr.open) return;

    const travailleur = await obtenirTravailleurOcr();
    if (!dialogueOcr.open) return; // annulé pendant le chargement

    const { data } = await avecDelaiMax(travailleur.recognize(imagePreparee), DELAI_MAX_ANALYSE_OCR_MS);
    if (!dialogueOcr.open) return; // annulé pendant l'analyse

    const valeurs = extraireValeursNutritionnelles(data.text || '');
    const auMoinsUneValeurTrouvee = Object.values(valeurs).some((v) => v !== null);

    if (!auMoinsUneValeurTrouvee) {
      afficherErreurOcr("Aucune valeur nutritionnelle n'a pu être repérée sur la photo. Reprenez la photo bien cadrée sur le tableau nutritionnel, ou passez à la saisie manuelle.");
      return;
    }

    ocrEnCours = false;
    dialogueOcr.close();
    ouvrirConfirmationOcr(valeurs, uniteDepuisTexteEtiquette(data.text || ''));
  } catch (erreur) {
    if (!dialogueOcr.open) return; // annulé entre-temps

    if (erreur && erreur.type === 'delai-depasse') {
      // Le worker peut être resté occupé en arrière-plan : on le
      // recrée proprement pour la prochaine tentative plutôt que de le
      // réutiliser dans un état incertain.
      await terminerTravailleurOcr();
      afficherErreurOcr("L'analyse prend trop de temps. Réessayez avec une photo plus nette, ou passez à la saisie manuelle.");
    } else {
      afficherErreurOcr("Une erreur inattendue est survenue pendant l'analyse. Réessayez, ou passez à la saisie manuelle.");
    }
  } finally {
    ocrEnCours = false;
  }
}

// Pré-remplit l'écran de confirmation (partagé avec le scanner, Phase 3)
// avec les valeurs lues par l'OCR. Le nom est laissé vide : un nom
// deviné à partir du texte brut de l'étiquette serait peu fiable (ce
// n'est presque jamais la première ligne lisible), mieux vaut le faire
// saisir par l'utilisateur que proposer une valeur hasardeuse.
function ouvrirConfirmationOcr(valeurs, unite) {
  produitEnConfirmation = null;
  reinitialiserValidationNombres(formConfirmation);

  $('#confirmation-origine').textContent = 'Valeurs lues automatiquement sur la photo — à vérifier avant de valider';

  $('#c-nom').value = '';
  $('#c-calories').value = nombreVersChamp(valeurs.calories);
  $('#c-proteines').value = nombreVersChamp(valeurs.proteines);
  $('#c-glucides').value = nombreVersChamp(valeurs.glucides);
  $('#c-lipides').value = nombreVersChamp(valeurs.lipides);
  $('#c-quantite').value = 100;
  $('#c-repas').value = repasCible;
  appliquerUnite(formConfirmation, unite);

  mettreAJourCalculConfirmation();
  dialogueConfirmation.showModal();
  $('#c-nom').focus();
}

$('#btn-annuler-ocr').addEventListener('click', () => dialogueOcr.close());
dialogueOcr.addEventListener('close', () => {
  if (ocrEnCours) terminerTravailleurOcr();
});

$('#btn-ocr-reprendre-photo').addEventListener('click', () => {
  zoneErreurOcr.hidden = true;
  dialogueOcr.close();
  entreePhotoEtiquette.click();
});

$('#btn-ocr-saisie-manuelle').addEventListener('click', () => {
  dialogueOcr.close();
  ouvrirDialogueAjout(repasCible);
});


/* ============================================================
   14. EXTRACTION DES VALEURS NUTRITIONNELLES DEPUIS LE TEXTE OCR
   ============================================================
   Le texte renvoyé par Tesseract est brut : sauts de ligne pas
   toujours là où on les attend, caractères mal reconnus, accents
   parfois perdus. La logique ci-dessous reste volontairement simple
   (recherche par mots-clés) plutôt que de tenter de reconstruire la
   mise en page d'origine du tableau nutritionnel. */

// Mots-clés recherchés pour chaque valeur (en minuscules, sans accents
// — voir `normaliser` ci-dessous). "kcal" est traité séparément avec
// une recherche plus précise, voir `chercherCalories`.
const MOTS_CLES_NUTRIMENTS = {
  calories:  ['energie', 'kcal'],
  proteines: ['proteines', 'proteine', 'protein'],
  glucides:  ['glucides', 'glucide', 'carbohydrate'],
  lipides:   ['lipides', 'lipide', 'matieres grasses', 'matiere grasse', 'mat. grasses', 'mat grasses']
};

// Retire les accents et met en minuscules, pour comparer un texte
// potentiellement mal reconnu sans se soucier des accents manqués ou
// déformés par l'OCR (ex. "Énergie" lu "Enerqie" reste comparable à
// "energie" une fois les accents ôtés).
function normaliser(texte) {
  return texte.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Extrait tous les nombres d'une ligne de texte (en ignorant "pour 100 g/ml").
// L'OCR peut renvoyer la virgule française ("6,3") ou un point : les deux sont acceptés.
function nombresDansLigne(ligne) {
  const sansReference = ligne.replace(/\bpour\s+100\s*(?:g|m\s*l)\b/gi, '');
  const correspondances = sansReference.match(/\d+(?:[.,]\d+)?/g) || [];
  return correspondances.map((n) => Number(n.replace(',', '.')));
}

// Cherche, pour un ensemble de mots-clés donné (une seule valeur —
// protéines, glucides ou lipides), le nombre le plus proche : d'abord
// sur la même ligne que le mot-clé (comme dans "Protéines ... 6,3 g"),
// puis sur la ligne suivante si celle du mot-clé ne contient aucun
// nombre (certaines étiquettes mettent la valeur juste en dessous).
function chercherValeur(lignes, motsCles) {
  for (let i = 0; i < lignes.length; i++) {
    const ligneNormalisee = normaliser(lignes[i]);
    const contientMotCle = motsCles.some((mot) => ligneNormalisee.includes(mot));
    if (!contientMotCle) continue;

    const nombresLigne = nombresDansLigne(lignes[i]);
    if (nombresLigne.length > 0) return nombresLigne[0];

    if (i + 1 < lignes.length) {
      const nombresLigneSuivante = nombresDansLigne(lignes[i + 1]);
      if (nombresLigneSuivante.length > 0) return nombresLigneSuivante[0];
    }
  }
  return null;
}

// Les calories ont un traitement à part :
// 1. Nombre collé au mot "kcal" (le plus fiable).
// 2. Sinon, paire kJ / kcal sans unité répétée sur la ligne d'énergie
//    (ex. "Énergie (kJ/kcal) 2255 / 539", rapport ~4,184).
// 3. Sinon, valeur en kJ convertie (÷ 4,184).
// 4. En dernier recours, recherche générique sur la ligne "energie".
function chercherCalories(texteBrut, lignes) {
  const correspondanceKcal = texteBrut.match(/(\d+(?:[.,]\d+)?)\s*k\s*cal/i);
  if (correspondanceKcal) return Number(correspondanceKcal[1].replace(',', '.'));

  for (let i = 0; i < lignes.length; i++) {
    const ligneNormalisee = normaliser(lignes[i]);
    if (!MOTS_CLES_NUTRIMENTS.calories.some((mot) => ligneNormalisee.includes(mot))) continue;

    const nombres = [
      ...nombresDansLigne(lignes[i]),
      ...(i + 1 < lignes.length ? nombresDansLigne(lignes[i + 1]) : [])
    ];
    for (let j = 0; j + 1 < nombres.length; j++) {
      const a = nombres[j];
      const b = nombres[j + 1];
      if (b > 0 && a / b >= 3.8 && a / b <= 4.6) return b;
    }
  }

  const correspondanceKj = texteBrut.match(/(\d+(?:[.,]\d+)?)\s*k\s*j\b/i);
  if (correspondanceKj) {
    const kj = Number(correspondanceKj[1].replace(',', '.'));
    if (Number.isFinite(kj) && kj > 0) return Math.round(kj / 4.184);
  }

  return chercherValeur(lignes, MOTS_CLES_NUTRIMENTS.calories);
}

// Une étiquette de boisson donne ses valeurs "pour 100 ml" : si cette
// mention est lue sur la photo, l'écran de confirmation propose "ml"
// d'office (Phase 7). L'OCR sépare parfois les lettres ("100 m l"),
// d'où les espaces facultatifs.
function uniteDepuisTexteEtiquette(texteBrut) {
  return /100\s*m\s*l\b/i.test(texteBrut) ? 'ml' : 'g';
}

// Point d'entrée : analyse le texte brut renvoyé par Tesseract et tente
// d'en extraire les quatre valeurs nutritionnelles pour 100 g. Une
// valeur non trouvée vaut `null` (jamais 0, pour ne pas confondre
// "non trouvé" et "vraiment égal à zéro" sur l'écran de confirmation).
function extraireValeursNutritionnelles(texteBrut) {
  const lignes = texteBrut.split('\n').map((l) => l.trim()).filter(Boolean);

  return {
    calories:  chercherCalories(texteBrut, lignes),
    proteines: chercherValeur(lignes, MOTS_CLES_NUTRIMENTS.proteines),
    glucides:  chercherValeur(lignes, MOTS_CLES_NUTRIMENTS.glucides),
    lipides:   chercherValeur(lignes, MOTS_CLES_NUTRIMENTS.lipides)
  };
}


/* ============================================================
   15. DIALOGUE OBJECTIF ET ÉCRAN DE PREMIER LANCEMENT
   ============================================================ */

const dialogueObjectif = $('#dialogue-objectif');
const formObjectif = $('#form-objectif');

// Ouvre la boîte de dialogue "Objectif quotidien", pré-remplie avec les
// valeurs de l'objectif actuellement actif s'il y en a un.
async function ouvrirDialogueObjectif() {
  const [objectifActuel, parametres] = await Promise.all([
    objectifActifMaintenant(),
    obtenirParametres()
  ]);

  $('#f-objectif-calories').value = objectifActuel ? objectifActuel.objectifCalories : '';
  $('#f-objectif-proteines').value = objectifActuel ? objectifActuel.objectifProteines : '';
  $('#f-seuil-alerte').value = parametres.seuilAlerteKcal ?? 100;
  $('#f-objectif-glucides').value = objectifActuel && objectifActuel.objectifGlucides != null ? objectifActuel.objectifGlucides : '';
  $('#f-objectif-lipides').value = objectifActuel && objectifActuel.objectifLipides != null ? objectifActuel.objectifLipides : '';
  $('#f-objectif-eau').value = parametres.objectifEauMl ?? 2000;
  $('#objectif-options-avancees').open = Boolean(
    objectifActuel && (objectifActuel.objectifGlucides != null || objectifActuel.objectifLipides != null)
  );

  await synchroniserCaseNotifications();

  dialogueObjectif.showModal();
  $('#f-objectif-calories').focus();
}

$('#btn-modifier-objectif').addEventListener('click', ouvrirDialogueObjectif);
$('#btn-annuler-objectif').addEventListener('click', () => dialogueObjectif.close());


/* ---- Activation des notifications de dépassement (Phase 5) ----
   Volontairement dans ce dialogue plutôt qu'au premier lancement de
   l'app : demander la permission navigateur seulement quand
   l'utilisateur vient lui-même de cocher la case, jamais tout seul. */

const caseNotifications = $('#f-notifications-activees');
const etatNotifications = $('#notifications-etat');

function afficherEtatNotifications(message) {
  etatNotifications.textContent = message;
  etatNotifications.hidden = !message;
}

async function enregistrerPreferenceNotifications(activee) {
  const parametres = await obtenirParametres();
  parametres.notificationsPushActivees = activee;
  await BDD.remplacer('parametres', parametres);
}

// Aligne l'affichage de la case sur l'état réel à chaque ouverture du
// dialogue : si l'utilisateur a retiré la permission depuis les
// réglages de son navigateur (en dehors de l'app) depuis la dernière
// fois, on ne doit pas laisser la case cochée comme si de rien n'était.
async function synchroniserCaseNotifications() {
  const parametres = await obtenirParametres();
  const permissionSupportee = 'Notification' in window;
  const permissionRefusee = permissionSupportee && Notification.permission === 'denied';

  if (permissionRefusee && parametres.notificationsPushActivees) {
    parametres.notificationsPushActivees = false;
    await BDD.remplacer('parametres', parametres);
  }

  caseNotifications.checked = permissionSupportee && !permissionRefusee && parametres.notificationsPushActivees;
  caseNotifications.disabled = !permissionSupportee || permissionRefusee;

  if (!permissionSupportee) {
    afficherEtatNotifications('Les notifications ne sont pas prises en charge par ce navigateur.');
  } else if (permissionRefusee) {
    afficherEtatNotifications('Notifications bloquées pour ce site. Autorisez-les dans les paramètres de votre navigateur si vous changez d\'avis.');
  } else {
    afficherEtatNotifications('');
  }
}

caseNotifications.addEventListener('change', async () => {
  if (!caseNotifications.checked) {
    await enregistrerPreferenceNotifications(false);
    afficherEtatNotifications('');
    return;
  }

  // L'utilisateur vient de cocher la case : c'est le moment de demander
  // la permission au navigateur, seulement si elle n'a encore jamais
  // été demandée ('default'). Si elle a déjà été refusée, le navigateur
  // ne redemande de toute façon rien tout seul — inutile d'insister.
  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    caseNotifications.checked = false;
    if (permission === 'denied') caseNotifications.disabled = true;
    await enregistrerPreferenceNotifications(false);
    afficherEtatNotifications('Permission refusée : activez les notifications pour ce site dans les paramètres de votre navigateur si vous changez d\'avis.');
    return;
  }

  await enregistrerPreferenceNotifications(true);
  afficherEtatNotifications('');
});

formObjectif.addEventListener('submit', async (e) => {
  const calories = Number($('#f-objectif-calories').value);
  const proteines = Number($('#f-objectif-proteines').value);
  const champSeuil = $('#f-seuil-alerte').value.trim();
  const seuil = champSeuil === '' ? 100 : Number(champSeuil);

  const champGlucides = $('#f-objectif-glucides').value.trim();
  const glucides = champGlucides === '' ? null : Number(champGlucides);
  const champLipides = $('#f-objectif-lipides').value.trim();
  const lipides = champLipides === '' ? null : Number(champLipides);
  const champEau = $('#f-objectif-eau').value.trim();
  const eauMl = champEau === '' ? 2000 : Number(champEau);

  const glucidesValides = glucides === null || (Number.isFinite(glucides) && glucides > 0);
  const lipidesValides = lipides === null || (Number.isFinite(lipides) && lipides > 0);
  const eauValide = Number.isFinite(eauMl) && eauMl >= 0;

  if (!(calories > 0) || !(proteines > 0) || !Number.isFinite(calories) || !Number.isFinite(proteines)
    || !Number.isFinite(seuil) || seuil < 0 || !glucidesValides || !lipidesValides || !eauValide) {
    e.preventDefault();
    if (!glucidesValides || !lipidesValides || !eauValide) {
      $('#objectif-options-avancees').open = true;
    }
    return;
  }

  const parametres = await obtenirParametres();
  parametres.seuilAlerteKcal = Math.round(seuil);
  parametres.objectifEauMl = Math.round(eauMl);
  await BDD.remplacer('parametres', parametres);

  await definirNouvelObjectif(calories, proteines, glucides, lipides);
  await rafraichirEcran();
  annoncer('Objectif mis à jour.');
});

// Écran affiché uniquement au tout premier lancement, quand aucun
// objectif n'a jamais été défini : il bloque visuellement l'accès au
// journal tant que l'utilisateur n'a pas choisi un objectif de départ.
const vueOnboarding = $('#vue-onboarding');
const formOnboarding = $('#form-onboarding');

formOnboarding.addEventListener('submit', async (e) => {
  e.preventDefault();

  const calories = Number($('#ob-calories').value);
  const proteines = Number($('#ob-proteines').value);
  if (!(calories > 0) || !(proteines > 0) || !Number.isFinite(calories) || !Number.isFinite(proteines)) return;

  const bouton = formOnboarding.querySelector('button[type="submit"]');
  bouton.disabled = true;
  try {
    await definirNouvelObjectif(calories, proteines);
    vueOnboarding.hidden = true;
    await rafraichirEcran();
  } finally {
    bouton.disabled = false;
  }
});


/* ============================================================
   16. NAVIGATION ENTRE LES JOURS
   ============================================================ */

function changerJour(delta) {
  const d = new Date(jourAffiche + 'T00:00:00');
  d.setDate(d.getDate() + delta);
  const cible = dateISO(d);
  const aujourdhui = dateISO(new Date());
  jourAffiche = cible > aujourdhui ? aujourdhui : cible;
  rafraichirEcran();
}

// Une application installée peut rester ouverte en arrière-plan pendant
// des heures. Si on la quitte le soir sur « Aujourd'hui » et qu'on y
// revient le lendemain matin, il faut passer au nouveau jour : sinon le
// petit-déjeuner serait ajouté au journal de la veille.
let dernierAujourdhui = dateISO(new Date());

function suivreChangementDeJour() {
  const maintenant = dateISO(new Date());
  if (maintenant === dernierAujourdhui) return;
  if (jourAffiche === dernierAujourdhui) jourAffiche = maintenant;
  dernierAujourdhui = maintenant;
  champDate.max = maintenant;
  rafraichirEcran();
  if (!vueTendances.hidden) rafraichirTendances();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') suivreChangementDeJour();
});

$('#btn-jour-prec').addEventListener('click', () => changerJour(-1));
$('#btn-jour-suiv').addEventListener('click', () => changerJour(1));
$('#btn-jour-txt').addEventListener('click', () => {
  suivreChangementDeJour();
  jourAffiche = dateISO(new Date());
  rafraichirEcran();
});


/* ============================================================
   17. TENDANCES — aperçu sur 7 ou 30 jours, calories ou protéines
   ============================================================ */

let periodeTendances = 7;
let metriqueTendances = 'calories';

async function calculerTendances(nbJours) {
  const tousLesObjectifs = await BDD.tout('objectifs');
  const jours = [];

  for (let i = nbJours - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const iso = dateISO(d);

    const entrees = await entreesDuJour(iso);
    const calories = entrees.reduce((s, e) => s + (e.caloriesCalculees || 0), 0);
    const proteines = entrees.reduce((s, e) => s + (e.proteinesCalculees || 0), 0);
    const objectifDuJour = objectifDansListeA(tousLesObjectifs, iso);

    jours.push({
      iso,
      calories,
      proteines,
      objectifCalories: objectifDuJour ? objectifDuJour.objectifCalories : null,
      objectifProteines: objectifDuJour ? objectifDuJour.objectifProteines : null
    });
  }

  return jours;
}

function mettreAJourPilulesTendances() {
  $('#btn-periode-7').setAttribute('aria-pressed', String(periodeTendances === 7));
  $('#btn-periode-30').setAttribute('aria-pressed', String(periodeTendances === 30));
  $('#btn-metrique-calories').setAttribute('aria-pressed', String(metriqueTendances === 'calories'));
  $('#btn-metrique-proteines').setAttribute('aria-pressed', String(metriqueTendances === 'proteines'));
}

$('#btn-periode-7').addEventListener('click', () => {
  if (periodeTendances === 7) return;
  periodeTendances = 7;
  mettreAJourPilulesTendances();
  rafraichirTendances();
});

$('#btn-periode-30').addEventListener('click', () => {
  if (periodeTendances === 30) return;
  periodeTendances = 30;
  mettreAJourPilulesTendances();
  rafraichirTendances();
});

$('#btn-metrique-calories').addEventListener('click', () => {
  if (metriqueTendances === 'calories') return;
  metriqueTendances = 'calories';
  mettreAJourPilulesTendances();
  rafraichirTendances();
});

$('#btn-metrique-proteines').addEventListener('click', () => {
  if (metriqueTendances === 'proteines') return;
  metriqueTendances = 'proteines';
  mettreAJourPilulesTendances();
  rafraichirTendances();
});

async function rafraichirTendances() {
  mettreAJourPilulesTendances();

  const estProteines = metriqueTendances === 'proteines';
  const unite = estProteines ? 'g' : 'kcal';
  const nomMetrique = estProteines ? 'protéines' : 'calories';

  $('#tendances-titre').textContent = `${periodeTendances} derniers jours`;
  const graphique = $('#graphique-tendances');
  graphique.classList.toggle('mode-30', periodeTendances === 30);
  graphique.setAttribute('aria-label', `Graphique des ${nomMetrique} des ${periodeTendances} derniers jours`);

  $('#legende-normale-texte').textContent = estProteines ? 'Apport du jour' : "Sous l'objectif";
  $('#legende-depassement-item').hidden = estProteines;

  const jours = await calculerTendances(periodeTendances);
  const aujourdhui = dateISO(new Date());

  const valeurDe = (j) => (estProteines ? j.proteines : j.calories);
  const objectifDe = (j) => (estProteines ? j.objectifProteines : j.objectifCalories);

  const maxObjectif = Math.max(0, ...jours.map((j) => objectifDe(j) || 0));
  const maxTotal = Math.max(0, ...jours.map((j) => valeurDe(j)));
  const echelleMax = Math.max(maxObjectif, maxTotal, 1) * 1.1;

  graphique.innerHTML = jours.map((j) => {
    const valeur = valeurDe(j);
    const objectif = objectifDe(j);
    const hauteurBarre = Math.min(100, (valeur / echelleMax) * 100);
    const hauteurObjectif = objectif !== null
      ? Math.min(100, (objectif / echelleMax) * 100)
      : null;
    // En mode Protéines, les barres ne passent jamais en rouge danger.
    const depasse = !estProteines && objectif !== null && Math.round(valeur) > objectif;
    const nonVide = valeur > 0;
    const dateObjet = new Date(j.iso + 'T00:00:00');
    const libelleCourt = periodeTendances === 30
      ? dateObjet.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
      : dateObjet.toLocaleDateString('fr-FR', { weekday: 'short' });
    const libelleComplet = dateObjet.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const infobulle = objectif !== null
      ? `${Math.round(valeur)} ${unite} (objectif ${objectif} ${unite})`
      : `${Math.round(valeur)} ${unite}`;

    return `
      <button type="button" class="colonne-tendance${j.iso === aujourdhui ? ' aujourdhui' : ''}" data-date="${j.iso}" aria-label="${echapper(libelleComplet + ' : ' + infobulle)}">
        <span class="valeur-tendance">${nonVide ? Math.round(valeur) : '—'}</span>
        <div class="piste-tendance" title="${echapper(infobulle)}">
          ${hauteurObjectif !== null ? `<div class="ligne-objectif" style="bottom:${hauteurObjectif}%"></div>` : ''}
          <div class="barre-tendance${depasse ? ' depassement' : ''}${nonVide ? ' non-vide' : ''}" style="height:${hauteurBarre}%"></div>
        </div>
        <span class="etiquette-jour">${echapper(libelleCourt)}</span>
      </button>
    `;
  }).join('');

  const resume = $('#tendances-resume');
  const joursAvecObjectif = jours.filter((j) => objectifDe(j) !== null);
  const joursRenseignes = jours.filter((j) => valeurDe(j) > 0);

  if (joursAvecObjectif.length === 0) {
    resume.textContent = "Aucun objectif n'était défini sur cette période.";
    return;
  }

  if (joursRenseignes.length === 0) {
    resume.textContent = `Aucun aliment enregistré sur les ${periodeTendances} derniers jours.`;
    return;
  }

  const moyenne = Math.round(joursRenseignes.reduce((s, j) => s + valeurDe(j), 0) / joursRenseignes.length);
  const precisionJours = joursRenseignes.length < periodeTendances
    ? ` (sur ${joursRenseignes.length} jour${joursRenseignes.length > 1 ? 's' : ''} renseigné${joursRenseignes.length > 1 ? 's' : ''})`
    : ` sur ${periodeTendances} jours`;

  let texteGlissant = '';
  if (periodeTendances === 30) {
    const septDerniers = jours.slice(-7).filter((j) => valeurDe(j) > 0);
    if (septDerniers.length > 0) {
      const moy7 = Math.round(septDerniers.reduce((s, j) => s + valeurDe(j), 0) / septDerniers.length);
      texteGlissant = ` · moyenne 7 derniers j : ${moy7} ${unite}/jour`;
    }
  }

  let texteObjectif;
  if (estProteines) {
    const nbAtteints = joursAvecObjectif.filter((j) => Math.round(valeurDe(j)) >= objectifDe(j)).length;
    texteObjectif = `objectif protéines atteint ${nbAtteints} jour${nbAtteints > 1 ? 's' : ''}`;
  } else {
    const nbDepassements = joursAvecObjectif.filter((j) => Math.round(valeurDe(j)) > objectifDe(j)).length;
    texteObjectif = `objectif dépassé ${nbDepassements} jour${nbDepassements > 1 ? 's' : ''}`;
  }

  resume.textContent = `Moyenne : ${moyenne} ${unite}/jour${precisionJours}${texteGlissant} · ${texteObjectif}.`;
}

$('#graphique-tendances').addEventListener('click', (e) => {
  const colonne = e.target.closest('.colonne-tendance');
  if (!colonne || !colonne.dataset.date) return;
  jourAffiche = colonne.dataset.date;
  basculerVue('journal');
  rafraichirEcran();
});


/* ============================================================
   18. FAVORIS — étoile sur le journal, liste dans la fenêtre d'ajout
   ============================================================
   Un favori est simplement une fiche du magasin "produits" qui porte
   `favori: true`. Les fiches enregistrées avant cette fonctionnalité
   n'ont pas ce champ : elles sont lues comme "pas favori", aucune
   conversion des anciennes données n'est donc nécessaire. */

// Construit le bouton étoile d'une ligne du journal. Sans fiche produit
// retrouvée (cas qui ne devrait pas arriver), on laisse un espace vide
// de la même largeur pour garder les lignes alignées.
function htmlBoutonFavori(entree, produit) {
  if (!produit) return '<span class="btn-favori-vide" aria-hidden="true"></span>';

  const estFavori = produit.favori === true;
  return `
    <button type="button" class="btn-favori" data-id="${entree.id}"
            aria-pressed="${estFavori}" aria-label="Favori : ${echapper(entree.nomAffiche)}"
            title="${estFavori ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${estFavori ? '★' : '☆'}</button>`;
}

// Ajoute la fiche aux favoris, ou l'en retire si elle y était déjà.
// Renvoie le nouvel état (true = c'est maintenant un favori).
async function basculerFavori(produit) {
  produit.favori = !produit.favori;
  await BDD.remplacer('produits', produit);
  return produit.favori;
}

// Appui sur l'étoile d'une ligne du journal.
conteneur.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-favori');
  if (!btn) return;

  const id = Number(btn.dataset.id);
  const entree = await BDD.unePar('journal', id);
  const produit = entree ? await produitDeLEntree(entree) : null;
  if (!produit) return;

  const estFavori = await basculerFavori(produit);
  await rafraichirEcran();
  // L'écran vient d'être redessiné : on remet le focus sur la nouvelle
  // étoile pour ne pas perdre sa place (clavier, lecteur d'écran).
  const nouvelleEtoile = conteneur.querySelector(`.btn-favori[data-id="${id}"]`);
  if (nouvelleEtoile) nouvelleEtoile.focus();
  annoncer(estFavori ? `${produit.nom} ajouté aux favoris.` : `${produit.nom} retiré des favoris.`);
});

const listeFavoris = $('#liste-favoris');
const messageFavorisVide = $('#favoris-vide');

// Tous les favoris, classés par ordre alphabétique.
async function produitsFavoris() {
  const produits = await BDD.tout('produits');
  return produits
    .filter((p) => p.favori === true)
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
}

// (Re)construit la liste des favoris dans la fenêtre "Ajouter un aliment".
async function afficherFavoris() {
  const favoris = await produitsFavoris();
  messageFavorisVide.hidden = favoris.length > 0;

  listeFavoris.innerHTML = favoris.map((p) => `
    <li class="ligne-favori">
      <button type="button" class="btn-choisir-favori" data-id="${p.id}">
        <span class="nom">${echapper(p.nom)}</span>
        <span class="detail">${formaterNombre(p.caloriesPour100g)} kcal / 100 ${uniteDe(p)}</span>
      </button>
      <button type="button" class="btn-retirer-favori" data-id="${p.id}"
              aria-label="Retirer ${echapper(p.nom)} des favoris" title="Retirer des favoris">★</button>
    </li>
  `).join('');
}

listeFavoris.addEventListener('click', async (e) => {
  // Étoile pleine à droite d'un favori : on le retire de la liste.
  const btnRetirer = e.target.closest('.btn-retirer-favori');
  if (btnRetirer) {
    const produit = await BDD.unePar('produits', Number(btnRetirer.dataset.id));
    if (!produit || !produit.favori) return;
    await basculerFavori(produit);
    await afficherFavoris();
    await rafraichirEcran(); // les étoiles du journal suivent le changement
    annoncer(`${produit.nom} retiré des favoris.`);
    return;
  }

  // Nom d'un favori : on passe directement à l'écran de confirmation
  // (le même que pour un produit scanné), le curseur dans la quantité,
  // puisque c'est la seule chose qui change d'une fois sur l'autre.
  const btnChoisir = e.target.closest('.btn-choisir-favori');
  if (btnChoisir) {
    const produit = await BDD.unePar('produits', Number(btnChoisir.dataset.id));
    if (!produit) return;
    dialogueChoix.close();
    ouvrirConfirmation(produit, 'Depuis vos favoris — valeurs modifiables avant l\'ajout');
    $('#c-quantite').focus();
    $('#c-quantite').select();
  }
});


/* ============================================================
   19. DÉTAIL D'UN ALIMENT DU JOURNAL — et modification de la quantité
   ============================================================
   Toucher un aliment du journal (son nom ou ses calories) ouvre une
   fenêtre avec ses calories et macronutriments pour la quantité
   consommée, à côté des valeurs pour 100 g. La quantité et l'unité
   (g / ml) y sont modifiables : le tableau suit la saisie, et
   "Enregistrer" met à jour la ligne et les totaux du jour. Comme la
   suppression, la modification reste possible sur un jour passé, pour
   corriger une erreur. */

const dialogueDetail = $('#dialogue-detail');
const formDetail = $('#form-detail');
const champQuantiteDetail = $('#d-quantite');
const detailEditionAvancee = $('#detail-edition-avancee');

// Ligne du journal affichée dans la fenêtre de détail.
let entreeEnDetail = null;

conteneur.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-detail');
  if (!btn) return;
  await ouvrirDetail(Number(btn.dataset.id));
});

async function ouvrirDetail(id) {
  const entree = await lireEntreeComplete(id);
  if (!entree) return;
  entreeEnDetail = entree;
  reinitialiserValidationNombres(formDetail);

  const repas = REPAS.find((r) => r.id === entree.repas);
  $('#detail-nom').textContent = entree.nomAffiche;
  $('#detail-contexte').textContent = `${repas ? repas.label : ''} · ${libelleJour(entree.date)}`;
  champQuantiteDetail.value = nombreVersChamp(entree.quantiteGrammes);
  $('#d-repas').value = entree.repas;
  $('#d-nom').value = entree.nomAffiche;
  $('#d-calories').value = nombreVersChamp(entree.caloriesPour100g);
  $('#d-proteines').value = nombreVersChamp(entree.proteinesPour100g);
  $('#d-glucides').value = nombreVersChamp(entree.glucidesPour100g);
  $('#d-lipides').value = nombreVersChamp(entree.lipidesPour100g);
  detailEditionAvancee.open = false;

  appliquerUnite(formDetail, uniteDe(entree));
  afficherTableauNutrition(entree, entree.quantiteGrammes);

  if (!dialogueDetail.open) dialogueDetail.showModal();
}

function lireValeurNutrimentDetail(selecteur, valeurOriginale) {
  const brut = $(selecteur).value.trim();
  if (brut === '') return valeurOriginale === null || valeurOriginale === undefined ? null : 0;
  const nombre = lireNombre(brut);
  return Number.isNaN(nombre) ? valeurOriginale : nombre;
}

function construireApercuDetail(entree) {
  const quantiteTapee = lireNombre(champQuantiteDetail.value);
  const quantite = quantiteTapee > 0 ? quantiteTapee : entree.quantiteGrammes;
  const caloriesPour100g = lireValeurNutrimentDetail('#d-calories', entree.caloriesPour100g);
  const proteinesPour100g = lireValeurNutrimentDetail('#d-proteines', entree.proteinesPour100g);
  const glucidesPour100g = lireValeurNutrimentDetail('#d-glucides', entree.glucidesPour100g);
  const lipidesPour100g = lireValeurNutrimentDetail('#d-lipides', entree.lipidesPour100g);

  const inchangee =
    quantite === entree.quantiteGrammes &&
    caloriesPour100g === entree.caloriesPour100g &&
    proteinesPour100g === entree.proteinesPour100g &&
    glucidesPour100g === entree.glucidesPour100g &&
    lipidesPour100g === entree.lipidesPour100g;

  if (inchangee) return entree;

  return calculerValeursEntree({
    ...entree,
    quantiteGrammes: quantite,
    caloriesPour100g,
    proteinesPour100g,
    glucidesPour100g,
    lipidesPour100g
  });
}

// Remplit le tableau "Pour X g | Pour 100 g". Une valeur inconnue (une
// ancienne ligne dont la fiche produit est introuvable) est affichée
// comme telle, jamais remplacée par un 0 trompeur. `unite` : celle en
// cours de choix dans la fenêtre (par défaut, celle de la ligne).
function afficherTableauNutrition(entree, quantite, unite = uniteDe(entree)) {
  const e = quantite === entree.quantiteGrammes
    ? entree
    : calculerValeursEntree({ ...entree, quantiteGrammes: quantite });
  const lignes = [
    { libelle: 'Calories',  consomme: e.caloriesCalculees,  pour100g: e.caloriesPour100g,  unite: 'kcal' },
    { libelle: 'Protéines', consomme: e.proteinesCalculees, pour100g: e.proteinesPour100g, unite: 'g' },
    { libelle: 'Glucides',  consomme: e.glucidesCalculees,  pour100g: e.glucidesPour100g,  unite: 'g' },
    { libelle: 'Lipides',   consomme: e.lipidesCalculees,   pour100g: e.lipidesPour100g,   unite: 'g' }
  ];
  const cellule = (valeur, uniteLigne) => (valeur === null || valeur === undefined
    ? '<span class="valeur-inconnue">non renseigné</span>'
    : `${formaterNombre(valeur)} ${uniteLigne}`);

  $('#detail-entete-quantite').textContent = `Pour ${formaterNombre(quantite, 2)} ${unite}`;
  $('#detail-lignes').innerHTML = lignes.map((l) => `
    <tr>
      <th scope="row">${l.libelle}</th>
      <td>${cellule(l.consomme, l.unite)}</td>
      <td>${cellule(l.pour100g, l.unite)}</td>
    </tr>
  `).join('');
  $('#detail-valeurs-inconnues').hidden = lignes.every((l) => l.pour100g !== null && l.pour100g !== undefined);
}

$('#btn-fermer-detail').addEventListener('click', () => dialogueDetail.close());
brancherVerificationNombres(formDetail);

// Le tableau et les libellés suivent la saisie en cours : quantité,
// unité et valeurs pour 100 g/ml.
function rafraichirTableauDetail() {
  if (!entreeEnDetail) return;
  const apercu = construireApercuDetail(entreeEnDetail);
  const unite = formDetail.elements.unite.value;
  afficherUnite(formDetail, unite);
  afficherTableauNutrition(apercu, apercu.quantiteGrammes, unite);
}

['d-quantite', 'd-calories', 'd-proteines', 'd-glucides', 'd-lipides'].forEach((id) => {
  $('#' + id).addEventListener('input', rafraichirTableauDetail);
});
formDetail.addEventListener('change', (e) => {
  if (e.target.name === 'unite') rafraichirTableauDetail();
});

formDetail.addEventListener('submit', async (e) => {
  verifierChampsNombres(formDetail);
  if (!formDetail.checkValidity()) {
    e.preventDefault();
    if (detailEditionAvancee.querySelector(':invalid')) detailEditionAvancee.open = true;
    formDetail.reportValidity();
    return;
  }

  const entree = entreeEnDetail; // retenue ici : la fenêtre se ferme tout de suite
  const quantite = lireNombre(champQuantiteDetail.value);
  const unite = formDetail.elements.unite.value;
  const repas = $('#d-repas').value;
  const nomAffiche = $('#d-nom').value.trim();
  const caloriesPour100g = lireNombre($('#d-calories').value);

  if (!entree || !(quantite > 0) || !nomAffiche || Number.isNaN(caloriesPour100g)) {
    e.preventDefault();
    return;
  }

  const quantiteInchangee = quantite === lireNombre(nombreVersChamp(entree.quantiteGrammes));
  const nouvelleQuantite = quantiteInchangee ? entree.quantiteGrammes : quantite;
  const caloriesInchangees = caloriesPour100g === lireNombre(nombreVersChamp(entree.caloriesPour100g));
  const nouveauCalories = caloriesInchangees ? entree.caloriesPour100g : caloriesPour100g;

  const lireOptionnel = (sel, orig) => {
    const brut = $(sel).value.trim();
    if (brut === '') return orig === null || orig === undefined ? null : 0;
    const n = lireNombre(brut);
    return n === lireNombre(nombreVersChamp(orig)) ? orig : n;
  };

  const proteinesPour100g = lireOptionnel('#d-proteines', entree.proteinesPour100g);
  const glucidesPour100g = lireOptionnel('#d-glucides', entree.glucidesPour100g);
  const lipidesPour100g = lireOptionnel('#d-lipides', entree.lipidesPour100g);

  const rienChange =
    nouvelleQuantite === entree.quantiteGrammes &&
    unite === uniteDe(entree) &&
    repas === entree.repas &&
    nomAffiche === entree.nomAffiche &&
    nouveauCalories === entree.caloriesPour100g &&
    proteinesPour100g === entree.proteinesPour100g &&
    glucidesPour100g === entree.glucidesPour100g &&
    lipidesPour100g === entree.lipidesPour100g;

  if (rienChange) return;

  await modifierEntree(entree, {
    quantite: nouvelleQuantite,
    unite,
    repas,
    nomAffiche,
    caloriesPour100g: nouveauCalories,
    proteinesPour100g,
    glucidesPour100g,
    lipidesPour100g
  });
  await rafraichirEcran();
  annoncer(`${entree.nomAffiche} : ${formaterNombre(entree.quantiteGrammes, 2)} ${unite} enregistrés.`);
});


/* ============================================================
   20. UNITÉ — grammes ou millilitres
   ============================================================
   Un liquide se mesure en ml, et son étiquette donne ses valeurs
   "pour 100 ml" : le calcul (valeur pour 100 × quantité / 100) est le
   même qu'en grammes, l'unité ne change que les libellés. Elle est
   choisie dans les fenêtres d'ajout (manuel, confirmation), enregistrée
   sur la fiche produit (proposée d'office la fois suivante) et sur
   chaque ligne du journal, et reste modifiable ensuite dans le détail
   d'un aliment (section 19, qui gère ses propres libellés). */

// Unité d'une fiche ou d'une ligne. Tout ce qui n'est pas explicitement
// en "ml" est en grammes : c'est le cas des données d'avant la Phase 7.
function uniteDe(objet) {
  return objet && objet.unite === 'ml' ? 'ml' : 'g';
}

// Remplace "g" par "ml" (ou l'inverse) dans les libellés d'un
// formulaire : chaque emplacement est un <span data-unite>.
function afficherUnite(formulaire, unite) {
  formulaire.querySelectorAll('[data-unite]').forEach((el) => { el.textContent = unite; });
}

// Coche le bouton d'unité voulu dans un formulaire et met les libellés
// à jour en conséquence.
function appliquerUnite(formulaire, unite) {
  formulaire.elements.unite.value = unite;
  afficherUnite(formulaire, unite);
}

// Quand l'utilisateur change lui-même d'unité, les libellés suivent.
[formAjout, formConfirmation].forEach((formulaire) => {
  formulaire.addEventListener('change', (e) => {
    if (e.target.name === 'unite') afficherUnite(formulaire, e.target.value);
  });
});


/* ============================================================
   22. HYDRATATION — suivi quotidien en ml
   ============================================================ */

async function afficherHydratation() {
  const parametres = await obtenirParametres();
  const objectifEauMl = parametres.objectifEauMl ?? 2000;
  const carte = $('#carte-hydratation');

  if (objectifEauMl === 0) {
    carte.hidden = true;
    return;
  }

  const entree = await BDD.unePar('hydratation', jourAffiche);
  const quantiteMl = entree ? entree.quantiteMl : 0;

  carte.hidden = false;
  $('#hydratation-valeurs').textContent = `Eau : ${formaterNombre(quantiteMl, 0)} / ${formaterNombre(objectifEauMl, 0)} ml`;
  const pct = objectifEauMl > 0 ? Math.min(100, (quantiteMl / objectifEauMl) * 100) : 0;
  $('#hydratation-remplissage').style.width = `${pct}%`;
  $('#btn-eau-moins').disabled = quantiteMl <= 0;
}

async function ajusterHydratation(deltaMl) {
  const entree = await BDD.unePar('hydratation', jourAffiche);
  const actuel = entree ? entree.quantiteMl : 0;
  const nouveau = Math.max(0, actuel + deltaMl);
  await BDD.remplacer('hydratation', { date: jourAffiche, quantiteMl: nouveau });
  await afficherHydratation();
  annoncer(`Eau : ${nouveau} ml.`);
}

$('#btn-eau-moins').addEventListener('click', () => ajusterHydratation(-250));
$('#btn-eau-plus-250').addEventListener('click', () => ajusterHydratation(250));
$('#btn-eau-plus-500').addEventListener('click', () => ajusterHydratation(500));


/* ============================================================
   23. COPIER UN REPAS & REPAS TYPES (RECETTES)
   ============================================================ */

const dialogueCopierRepas = $('#dialogue-copier-repas');
const formCopierRepas = $('#form-copier-repas');

async function mettreAJourResumeCopierHier() {
  const hier = veilleDe(jourAffiche);
  const entreesHier = (await entreesDuJour(hier)).filter((e) => e.repas === repasCible);
  const repas = REPAS.find((r) => r.id === repasCible);
  const texteEl = $('#texte-choix-copier-repas');

  if (entreesHier.length > 0 && repas) {
    const n = entreesHier.length;
    texteEl.textContent = `Copier le ${repas.label.toLowerCase()} d'hier (${n} aliment${n > 1 ? 's' : ''})`;
  } else {
    texteEl.textContent = "Copier un repas d'un autre jour";
  }
}

async function ouvrirDialogueCopierRepas(repasId) {
  repasCible = repasId;
  const repas = REPAS.find((r) => r.id === repasId);
  $('#copier-cible-info').textContent = `Vers : ${repas ? repas.label : ''} · ${libelleJour(jourAffiche)}`;

  const hier = veilleDe(jourAffiche);
  const aujourdhui = dateISO(new Date());
  $('#copier-date').max = veilleDe(aujourdhui);
  $('#copier-date').value = hier;
  $('#copier-repas-source').value = repasId;

  await rafraichirApercuCopie();
  dialogueCopierRepas.showModal();
}

async function entreesPourCopie(dateSource, repasSource) {
  if (!dateSource || !repasSource) return [];
  return (await entreesDuJour(dateSource))
    .filter((e) => e.repas === repasSource)
    .sort((a, b) => a.id - b.id);
}

async function rafraichirApercuCopie() {
  const entrees = await entreesPourCopie($('#copier-date').value, $('#copier-repas-source').value);
  const liste = $('#copier-apercu');
  const vide = $('#copier-apercu-vide');
  const btnConfirmer = $('#btn-confirmer-copier');

  btnConfirmer.disabled = entrees.length === 0;
  vide.hidden = entrees.length > 0;
  liste.innerHTML = entrees.map((e) => `
    <li class="ligne-apercu-copie">
      <span>${echapper(e.nomAffiche)} (${formaterNombre(e.quantiteGrammes, 2)} ${uniteDe(e)})</span>
      <strong>${Math.round(e.caloriesCalculees)} kcal</strong>
    </li>
  `).join('');
}

$('#btn-copier-hier').addEventListener('click', () => {
  $('#copier-date').value = veilleDe(jourAffiche);
  rafraichirApercuCopie();
});

$('#copier-date').addEventListener('change', rafraichirApercuCopie);
$('#copier-repas-source').addEventListener('change', rafraichirApercuCopie);
$('#btn-annuler-copier').addEventListener('click', () => dialogueCopierRepas.close());

formCopierRepas.addEventListener('submit', async (e) => {
  const entrees = await entreesPourCopie($('#copier-date').value, $('#copier-repas-source').value);
  if (entrees.length === 0) {
    e.preventDefault();
    return;
  }

  await BDD.ecrireDansPlusieurs(['journal'], (magasin) => {
    const store = magasin('journal');
    entrees.forEach((src) => {
      store.add(nouvelleEntree({
        repas: repasCible,
        produitRef: src.produitRef ?? null,
        nom: src.nomAffiche,
        quantite: src.quantiteGrammes,
        unite: uniteDe(src),
        calories: src.caloriesPour100g,
        proteines: src.proteinesPour100g,
        glucides: src.glucidesPour100g,
        lipides: src.lipidesPour100g
      }));
    });
  });

  await rafraichirEcran();
  annoncer(`${entrees.length} aliment${entrees.length > 1 ? 's' : ''} copié${entrees.length > 1 ? 's' : ''}.`);
});

/* ---- Repas types : création, affichage dans le choix et utilisation ---- */

const dialogueCreerRecette = $('#dialogue-creer-recette');
const formCreerRecette = $('#form-creer-recette');
let ingredientsRecetteEnCreation = [];

function totauxRecette(recette) {
  return (recette.ingredients || []).reduce((acc, ing) => {
    acc.calories += pourQuantite(ing.caloriesPour100g, ing.quantite) || 0;
    acc.proteines += pourQuantite(ing.proteinesPour100g, ing.quantite) || 0;
    return acc;
  }, { calories: 0, proteines: 0 });
}

async function ajouterRecetteAuJournal(recette, repasId) {
  const ingredients = recette.ingredients || [];
  if (ingredients.length === 0) return;

  await BDD.ecrireDansPlusieurs(['journal'], (magasin) => {
    const store = magasin('journal');
    ingredients.forEach((ing) => {
      store.add(nouvelleEntree({
        repas: repasId,
        produitRef: ing.produitRef ?? null,
        nom: ing.nom,
        quantite: ing.quantite,
        unite: uniteDe(ing),
        calories: ing.caloriesPour100g ?? 0,
        proteines: ing.proteinesPour100g ?? 0,
        glucides: ing.glucidesPour100g ?? 0,
        lipides: ing.lipidesPour100g ?? 0
      }));
    });
  });

  await rafraichirEcran();
  annoncer(`Repas type « ${recette.nom} » ajouté.`);
}

async function afficherRecettesChoix() {
  const recettes = (await BDD.tout('recettes'))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  const liste = $('#liste-recettes-choix');
  const vide = $('#recettes-choix-vide');

  vide.hidden = recettes.length > 0;
  liste.innerHTML = recettes.map((r) => {
    const tot = totauxRecette(r);
    const nb = (r.ingredients || []).length;
    return `
      <li>
        <button type="button" class="btn-choisir-recette" data-id="${r.id}">
          <span class="nom">${echapper(r.nom)}</span>
          <span class="detail">${Math.round(tot.calories)} kcal · ${formaterNombre(tot.proteines)} g prot · ${nb} ingrédient${nb > 1 ? 's' : ''}</span>
        </button>
      </li>
    `;
  }).join('');
}

$('#liste-recettes-choix').addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-choisir-recette');
  if (!btn) return;
  const recette = await BDD.unePar('recettes', Number(btn.dataset.id));
  if (!recette) return;
  dialogueChoix.close();
  await ajouterRecetteAuJournal(recette, repasCible);
});

async function ouvrirDialogueCreerRecette(repasId) {
  const entreesRepas = (await entreesDuJour(jourAffiche))
    .filter((e) => e.repas === repasId)
    .sort((a, b) => a.id - b.id);
  if (entreesRepas.length === 0) return;

  ingredientsRecetteEnCreation = entreesRepas.map((e) => ({
    nom: e.nomAffiche,
    quantite: e.quantiteGrammes,
    unite: uniteDe(e),
    caloriesPour100g: e.caloriesPour100g ?? 0,
    proteinesPour100g: e.proteinesPour100g ?? 0,
    glucidesPour100g: e.glucidesPour100g ?? 0,
    lipidesPour100g: e.lipidesPour100g ?? 0,
    produitRef: e.produitRef ?? null
  }));

  const repas = REPAS.find((r) => r.id === repasId);
  $('#rc-nom').value = repas ? repas.label : '';
  $('#rc-ingredients-liste').innerHTML = ingredientsRecetteEnCreation.map((ing) => `
    <li class="ligne-apercu-copie">
      <span>${echapper(ing.nom)}</span>
      <span>${formaterNombre(ing.quantite, 2)} ${ing.unite}</span>
    </li>
  `).join('');

  dialogueCreerRecette.showModal();
  $('#rc-nom').focus();
  $('#rc-nom').select();
}

$('#btn-annuler-creer-recette').addEventListener('click', () => dialogueCreerRecette.close());

formCreerRecette.addEventListener('submit', async (e) => {
  const nom = $('#rc-nom').value.trim();
  if (!nom || ingredientsRecetteEnCreation.length === 0) {
    e.preventDefault();
    return;
  }

  await BDD.ajouter('recettes', {
    nom,
    ingredients: ingredientsRecetteEnCreation
  });
  ingredientsRecetteEnCreation = [];
  annoncer(`Repas type « ${nom} » enregistré.`);
});


/* ============================================================
   24. DONNÉES, SAUVEGARDE JSON, EXPORT CSV & PASSERELLE RECETTES
   ============================================================ */

function telechargerFichier(nomFichier, contenu, typeMime) {
  const blob = new Blob([contenu], { type: typeMime });
  const url = URL.createObjectURL(blob);
  const lien = document.createElement('a');
  lien.href = url;
  lien.download = nomFichier;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function construireCsvJournal(entrees) {
  const echapperCsv = (valeur) => {
    const texte = String(valeur ?? '');
    if (/[;"\r\n]/.test(texte)) return `"${texte.replace(/"/g, '""')}"`;
    return texte;
  };
  const nombreCsv = (n) => {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '';
    return String(Math.round(Number(n) * 100) / 100).replace('.', ',');
  };
  const libelleRepas = (id) => {
    const r = REPAS.find((x) => x.id === id);
    return r ? r.label : id;
  };

  const entete = [
    'Date', 'Repas', 'Aliment', 'Quantité', 'Unité',
    'Calories (kcal)', 'Protéines (g)', 'Glucides (g)', 'Lipides (g)'
  ].join(';');

  const triees = [...entrees].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const lignes = triees.map((e) => [
    echapperCsv(e.date),
    echapperCsv(libelleRepas(e.repas)),
    echapperCsv(e.nomAffiche),
    nombreCsv(e.quantiteGrammes),
    echapperCsv(uniteDe(e)),
    nombreCsv(e.caloriesCalculees),
    nombreCsv(e.proteinesCalculees),
    nombreCsv(e.glucidesCalculees),
    nombreCsv(e.lipidesCalculees)
  ].join(';'));

  return '\uFEFF' + [entete, ...lignes].join('\r\n');
}

const dialogueDonnees = $('#dialogue-donnees');
const statutDonnees = $('#donnees-statut');
const blocImportMode = $('#import-choix-mode');
const blocConfirmRemplacer = $('#import-confirmation-remplacer');
let sauvegardeEnAttente = null;

function afficherStatutDonnees(message) {
  statutDonnees.textContent = message;
  statutDonnees.hidden = !message;
}

$('#btn-donnees').addEventListener('click', () => {
  sauvegardeEnAttente = null;
  blocImportMode.hidden = true;
  blocConfirmRemplacer.hidden = true;
  afficherStatutDonnees('');
  dialogueDonnees.showModal();
});

$('#btn-fermer-donnees').addEventListener('click', () => dialogueDonnees.close());

$('#btn-donnees-recettes').addEventListener('click', async () => {
  dialogueDonnees.close();
  await ouvrirDialogueRecettes(null);
});

$('#btn-exporter-json').addEventListener('click', async () => {
  const [objectifs, produits, journal, recettes, hydratation, parametres] = await Promise.all([
    BDD.tout('objectifs'),
    BDD.tout('produits'),
    BDD.tout('journal'),
    BDD.tout('recettes'),
    BDD.tout('hydratation'),
    BDD.tout('parametres')
  ]);

  const paquet = {
    application: 'omni-calories',
    format: 2,
    exporteLe: new Date().toISOString(),
    objectifs,
    produits,
    journal,
    recettes,
    hydratation,
    parametres
  };

  telechargerFichier(
    `omni-calories-sauvegarde-${dateISO(new Date())}.json`,
    JSON.stringify(paquet, null, 2),
    'application/json;charset=utf-8'
  );
  afficherStatutDonnees('Sauvegarde JSON exportée.');
});

$('#btn-exporter-csv').addEventListener('click', async () => {
  const journal = await BDD.tout('journal');
  const csv = construireCsvJournal(journal);
  telechargerFichier(
    `omni-calories-journal-${dateISO(new Date())}.csv`,
    csv,
    'text/csv;charset=utf-8'
  );
  afficherStatutDonnees(`Journal exporté en CSV (${journal.length} ligne${journal.length > 1 ? 's' : ''}).`);
});

$('#btn-importer-json').addEventListener('click', () => {
  $('#entree-import-json').click();
});

$('#entree-import-json').addEventListener('change', async () => {
  const fichier = $('#entree-import-json').files[0];
  $('#entree-import-json').value = '';
  if (!fichier) return;

  try {
    const contenu = JSON.parse(await fichier.text());
    if (!contenu || contenu.application !== 'omni-calories') {
      afficherStatutDonnees("Ce fichier n'est pas une sauvegarde Omni-Calories valide.");
      blocImportMode.hidden = true;
      return;
    }

    sauvegardeEnAttente = contenu;
    const nbJ = (contenu.journal || []).length;
    const nbP = (contenu.produits || []).length;
    const nbR = (contenu.recettes || []).length;
    $('#import-resume-fichier').textContent = `Sauvegarde reconnue : ${nbJ} ligne${nbJ > 1 ? 's' : ''} de journal, ${nbP} aliment${nbP > 1 ? 's' : ''}, ${nbR} repas type${nbR > 1 ? 's' : ''}.`;
    blocConfirmRemplacer.hidden = true;
    $('#import-boutons-mode').hidden = false;
    blocImportMode.hidden = false;
    afficherStatutDonnees('');
  } catch {
    afficherStatutDonnees('Impossible de lire ce fichier JSON.');
    blocImportMode.hidden = true;
  }
});

$('#btn-import-remplacer').addEventListener('click', () => {
  $('#import-boutons-mode').hidden = true;
  blocConfirmRemplacer.hidden = false;
});

$('#btn-annuler-remplacer').addEventListener('click', () => {
  blocConfirmRemplacer.hidden = true;
  $('#import-boutons-mode').hidden = false;
});

async function remplacerToutesDonnees(donnees) {
  const magasins = ['objectifs', 'produits', 'journal', 'recettes', 'hydratation', 'parametres'];
  await BDD.ecrireDansPlusieurs(magasins, (magasin) => {
    magasins.forEach((nom) => {
      const store = magasin(nom);
      store.clear();
      const liste = Array.isArray(donnees[nom]) ? donnees[nom] : [];
      liste.forEach((item) => store.put(item));
    });
  });

  if (await objectifActifMaintenant()) vueOnboarding.hidden = true;
  else vueOnboarding.hidden = false;

  await rafraichirEcran();
}

async function fusionnerDonnees(donnees) {
  const existantsProduits = await BDD.tout('produits');
  const parCode = new Map();
  const parEmpreinte = new Map();
  existantsProduits.forEach((p) => {
    if (p.codeBarres) parCode.set(p.codeBarres, p);
    else parEmpreinte.set(empreinteAliment(p), p);
  });

  // Réconciliation des identifiants produits pour les références numériques
  const correspondanceId = new Map();
  for (const imp of (donnees.produits || [])) {
    let cible = imp.codeBarres ? parCode.get(imp.codeBarres) : parEmpreinte.get(empreinteAliment(imp));
    if (cible) {
      correspondanceId.set(imp.id, cible.id);
      if (imp.favori && !cible.favori) {
        cible.favori = true;
        await BDD.remplacer('produits', cible);
      }
    } else {
      const { id: _ancienId, ...sansId } = imp;
      const nouvelId = await BDD.ajouter('produits', sansId);
      const cree = { ...sansId, id: nouvelId };
      correspondanceId.set(imp.id, nouvelId);
      if (cree.codeBarres) parCode.set(cree.codeBarres, cree);
      else parEmpreinte.set(empreinteAliment(cree), cree);
    }
  }

  const existantJournal = await BDD.tout('journal');
  const clesJournal = new Set(existantJournal.map((e) => `${e.date}|${e.repas}|${normaliser(e.nomAffiche)}|${e.quantiteGrammes}|${e.caloriesPour100g}`));
  const aAjouterJournal = [];
  for (const e of (donnees.journal || [])) {
    const cle = `${e.date}|${e.repas}|${normaliser(e.nomAffiche)}|${e.quantiteGrammes}|${e.caloriesPour100g}`;
    if (clesJournal.has(cle)) continue;
    clesJournal.add(cle);
    const { id: _id, ...sansId } = e;
    if (typeof sansId.produitRef === 'number' && correspondanceId.has(sansId.produitRef)) {
      sansId.produitRef = correspondanceId.get(sansId.produitRef);
    }
    aAjouterJournal.push(sansId);
  }

  const existantesRecettes = await BDD.tout('recettes');
  const nomsRecettes = new Set(existantesRecettes.map((r) => normaliser(r.nom)));
  const aAjouterRecettes = [];
  for (const r of (donnees.recettes || [])) {
    if (nomsRecettes.has(normaliser(r.nom))) continue;
    nomsRecettes.add(normaliser(r.nom));
    const { id: _id, ...sansId } = r;
    sansId.ingredients = (sansId.ingredients || []).map((ing) => ({
      ...ing,
      produitRef: typeof ing.produitRef === 'number' && correspondanceId.has(ing.produitRef)
        ? correspondanceId.get(ing.produitRef)
        : ing.produitRef
    }));
    aAjouterRecettes.push(sansId);
  }

  const existanteHydratation = new Map((await BDD.tout('hydratation')).map((h) => [h.date, h.quantiteMl]));
  const aMettreHydratation = [];
  for (const h of (donnees.hydratation || [])) {
    if (!h || !h.date) continue;
    const actuel = existanteHydratation.get(h.date) || 0;
    if (h.quantiteMl > actuel) aMettreHydratation.push({ date: h.date, quantiteMl: h.quantiteMl });
  }

  const existantsObjectifs = await BDD.tout('objectifs');
  const aAjouterObjectifs = existantsObjectifs.length === 0
    ? (donnees.objectifs || []).map(({ id: _id, ...sansId }) => sansId)
    : [];

  await BDD.ecrireDansPlusieurs(['journal', 'recettes', 'hydratation', 'objectifs'], (magasin) => {
    aAjouterJournal.forEach((item) => magasin('journal').add(item));
    aAjouterRecettes.forEach((item) => magasin('recettes').add(item));
    aMettreHydratation.forEach((item) => magasin('hydratation').put(item));
    aAjouterObjectifs.forEach((item) => magasin('objectifs').add(item));
  });

  if (await objectifActifMaintenant()) vueOnboarding.hidden = true;
  await rafraichirEcran();
}

$('#btn-import-fusionner').addEventListener('click', async () => {
  if (!sauvegardeEnAttente) return;
  await fusionnerDonnees(sauvegardeEnAttente);
  sauvegardeEnAttente = null;
  blocImportMode.hidden = true;
  afficherStatutDonnees('Sauvegarde fusionnée avec vos données.');
});

$('#btn-confirmer-remplacer').addEventListener('click', async () => {
  if (!sauvegardeEnAttente) return;
  await remplacerToutesDonnees(sauvegardeEnAttente);
  sauvegardeEnAttente = null;
  blocImportMode.hidden = true;
  blocConfirmRemplacer.hidden = true;
  afficherStatutDonnees('Données remplacées par la sauvegarde.');
});

/* ---- Dialogue gestion & passerelle des recettes (Omni-Cooking / Omni-Courses) ---- */

const dialogueRecettes = $('#dialogue-recettes');
const statutRecettes = $('#recettes-statut');

function afficherStatutRecettes(message) {
  statutRecettes.textContent = message;
  statutRecettes.hidden = !message;
}

async function ouvrirDialogueRecettes(repasOptionnel) {
  $('#recette-repas-cible').value = repasOptionnel || repasCible || 'dejeuner';
  afficherStatutRecettes('');
  await rafraichirGestionRecettes();
  dialogueRecettes.showModal();
}

async function rafraichirGestionRecettes() {
  const recettes = (await BDD.tout('recettes'))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  const liste = $('#liste-recettes-gestion');
  const vide = $('#recettes-gestion-vide');

  vide.hidden = recettes.length > 0;
  liste.innerHTML = recettes.map((r) => {
    const tot = totauxRecette(r);
    const nb = (r.ingredients || []).length;
    return `
      <li class="carte-recette" data-id="${r.id}">
        <div class="carte-recette-entete">
          <strong>${echapper(r.nom)}</strong>
          <span class="detail">${Math.round(tot.calories)} kcal · ${formaterNombre(tot.proteines)} g prot · ${nb} ingrédient${nb > 1 ? 's' : ''}</span>
        </div>
        <div class="carte-recette-actions">
          <button type="button" class="bouton-principal btn-utiliser-recette" data-id="${r.id}">Utiliser</button>
          <button type="button" class="bouton-secondaire btn-exporter-recette" data-id="${r.id}">Exporter JSON</button>
          <button type="button" class="bouton-secondaire btn-copier-omni-courses" data-id="${r.id}">Copier pour Omni-Courses</button>
          <button type="button" class="bouton-secondaire bouton-danger btn-supprimer-recette" data-id="${r.id}">Supprimer</button>
        </div>
      </li>
    `;
  }).join('');
}

async function copierTextePressePapiers(texte) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(texte);
      return true;
    } catch {
      /* repli ci-dessous */
    }
  }
  const zone = document.createElement('textarea');
  zone.value = texte;
  zone.style.position = 'fixed';
  zone.style.opacity = '0';
  document.body.appendChild(zone);
  zone.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  zone.remove();
  return ok;
}

$('#btn-fermer-recettes').addEventListener('click', () => dialogueRecettes.close());

$('#liste-recettes-gestion').addEventListener('click', async (e) => {
  const btnUtiliser = e.target.closest('.btn-utiliser-recette');
  if (btnUtiliser) {
    const recette = await BDD.unePar('recettes', Number(btnUtiliser.dataset.id));
    if (!recette) return;
    const repas = $('#recette-repas-cible').value;
    dialogueRecettes.close();
    await ajouterRecetteAuJournal(recette, repas);
    return;
  }

  const btnExporter = e.target.closest('.btn-exporter-recette');
  if (btnExporter) {
    const recette = await BDD.unePar('recettes', Number(btnExporter.dataset.id));
    if (!recette) return;
    const slug = normaliser(recette.nom).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recette';
    telechargerFichier(
      `omni-calories-recette-${slug}.json`,
      JSON.stringify({
        application: 'omni-calories-recette',
        format: 1,
        nom: recette.nom,
        ingredients: recette.ingredients
      }, null, 2),
      'application/json;charset=utf-8'
    );
    afficherStatutRecettes(`Recette « ${recette.nom} » exportée en JSON.`);
    return;
  }

  const btnCopier = e.target.closest('.btn-copier-omni-courses');
  if (btnCopier) {
    const recette = await BDD.unePar('recettes', Number(btnCopier.dataset.id));
    if (!recette) return;
    const lignes = (recette.ingredients || []).map((ing) => `${ing.nom} — ${formaterNombre(ing.quantite, 2)} ${uniteDe(ing)}`);
    await copierTextePressePapiers(`${recette.nom}\n${lignes.join('\n')}`);
    afficherStatutRecettes(`Ingrédients de « ${recette.nom} » copiés pour Omni-Courses.`);
    return;
  }

  const btnSupprimer = e.target.closest('.btn-supprimer-recette');
  if (btnSupprimer) {
    const id = Number(btnSupprimer.dataset.id);
    const recette = await BDD.unePar('recettes', id);
    await BDD.supprimer('recettes', id);
    await rafraichirGestionRecettes();
    afficherStatutRecettes(recette ? `Repas type « ${recette.nom} » supprimé.` : 'Repas type supprimé.');
  }
});

$('#btn-importer-recette').addEventListener('click', () => {
  $('#entree-import-recette').click();
});

async function importerRecetteJson(donnees) {
  if (!donnees || typeof donnees !== 'object') {
    throw new Error('Format invalide');
  }

  const nom = String(donnees.nom || donnees.titre || '').trim();
  if (!nom) throw new Error('Nom manquant');

  if (donnees.application === 'omni-calories-recette' && Array.isArray(donnees.ingredients)) {
    const ingredients = donnees.ingredients.map((ing) => ({
      nom: String(ing.nom || 'Ingrédient'),
      quantite: Number(ing.quantite) > 0 ? Number(ing.quantite) : 100,
      unite: ing.unite === 'ml' ? 'ml' : 'g',
      caloriesPour100g: Number(ing.caloriesPour100g) || 0,
      proteinesPour100g: Number(ing.proteinesPour100g) || 0,
      glucidesPour100g: Number(ing.glucidesPour100g) || 0,
      lipidesPour100g: Number(ing.lipidesPour100g) || 0,
      produitRef: ing.produitRef ?? null
    }));
    await BDD.ajouter('recettes', { nom, ingredients });
    return `Repas type « ${nom} » importé.`;
  }

  // Recette externe (ex. Omni-Cooking)
  if (Array.isArray(donnees.ingredients) && donnees.ingredients.some((i) => i && (i.caloriesPour100g != null || i.calories != null || i.kcal != null))) {
    const ingredients = donnees.ingredients.map((ing) => ({
      nom: String(ing.nom || ing.titre || 'Ingrédient'),
      quantite: Number(ing.quantite) > 0 ? Number(ing.quantite) : 100,
      unite: ing.unite === 'ml' ? 'ml' : 'g',
      caloriesPour100g: Number(ing.caloriesPour100g ?? ing.calories ?? ing.kcal) || 0,
      proteinesPour100g: Number(ing.proteinesPour100g ?? ing.proteines) || 0,
      glucidesPour100g: Number(ing.glucidesPour100g ?? ing.glucides) || 0,
      lipidesPour100g: Number(ing.lipidesPour100g ?? ing.lipides) || 0,
      produitRef: null
    }));
    await BDD.ajouter('recettes', { nom, ingredients });
    return `Recette « ${nom} » importée dans les repas types.`;
  }

  const kcalBrut = donnees.calories ?? donnees.kcal;
  if (kcalBrut != null) {
    const portions = Number(donnees.portions) > 0 ? Number(donnees.portions) : 1;
    const arrondir = (v) => Math.round((Number(v) || 0) / portions * 10) / 10;
    await BDD.ajouter('produits', {
      codeBarres: null,
      nom,
      caloriesPour100g: arrondir(kcalBrut),
      proteinesPour100g: arrondir(donnees.proteines),
      glucidesPour100g: arrondir(donnees.glucides),
      lipidesPour100g: arrondir(donnees.lipides),
      unite: 'g',
      source: 'omni-cooking'
    });
    return `Recette « ${nom} » importée dans le catalogue (100 g = 1 portion).`;
  }

  throw new Error('Aucune donnée nutritionnelle reconnue');
}

$('#entree-import-recette').addEventListener('change', async () => {
  const fichier = $('#entree-import-recette').files[0];
  $('#entree-import-recette').value = '';
  if (!fichier) return;

  try {
    const donnees = JSON.parse(await fichier.text());
    const msg = await importerRecetteJson(donnees);
    await rafraichirGestionRecettes();
    afficherStatutRecettes(msg);
  } catch {
    afficherStatutRecettes('Fichier de recette non reconnu ou incomplet.');
  }
});


/* ============================================================
   21. DÉMARRAGE
   ============================================================ */

async function demarrer() {
  construireSections();
  await BDD.ouvrir();

  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persisted()
      .then((deja) => deja || navigator.storage.persist())
      .catch(() => {});
  }

  // Phase 7 : complète les lignes du journal enregistrées par une
  // version précédente (voir section 3). Sans effet si tout est déjà à
  // jour. Un échec ne doit pas empêcher l'application de s'ouvrir : la
  // fenêtre de détail sait aussi compléter une ligne à la demande.
  try {
    await migrerAnciennesDonnees();
  } catch (erreur) {
    console.warn('Migration des anciennes lignes du journal impossible :', erreur);
  }

  // Premier lancement : aucun objectif n'a jamais été défini. On invite
  // l'utilisateur à en choisir un avant de lui montrer le journal.
  const objectifExistant = await objectifActifMaintenant();
  if (!objectifExistant) {
    vueOnboarding.hidden = false;
  }

  await rafraichirEcran();

  if ('serviceWorker' in navigator) {
    // Ce changement a aussi lieu à la toute première installation : on ne
    // recharge que si l'on a touché « Mettre à jour ».
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (miseAJourDemandee) location.reload();
    });
    navigator.serviceWorker.register('./sw.js').then(surveillerMisesAJour).catch(() => {});
  }
}

// ---------- Nouvelle version de l'application ----------
// Le service worker la télécharge en arrière-plan, puis ATTEND : rien ne
// change par surprise. Un bandeau propose « Mettre à jour », et c'est
// l'utilisateur qui choisit le moment.
let inscriptionSw = null;
let miseAJourDemandee = false;

function surveillerMisesAJour(inscription) {
  inscriptionSw = inscription;
  // Une version attendait déjà (téléchargée lors d'une visite précédente).
  montrerMiseAJour();
  inscription.addEventListener('updatefound', () => {
    const nouveau = inscription.installing;
    if (!nouveau) return;
    nouveau.addEventListener('statechange', () => {
      if (nouveau.state === 'installed') montrerMiseAJour();
    });
  });
  // À chaque retour dans l'application, on regarde s'il y a du nouveau.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') inscription.update().catch(() => {});
  });
}

function montrerMiseAJour() {
  // Sans « controller », c'est la toute première installation : rien à proposer.
  const prete = !!(inscriptionSw && inscriptionSw.waiting && navigator.serviceWorker.controller);
  document.getElementById('bandeau-mise-a-jour').hidden = !prete;
}

document.getElementById('btn-mise-a-jour').addEventListener('click', (e) => {
  if (!inscriptionSw || !inscriptionSw.waiting) return;
  miseAJourDemandee = true;
  e.currentTarget.disabled = true;
  e.currentTarget.textContent = 'Mise à jour…';
  inscriptionSw.waiting.postMessage({ type: 'activer' });
});

demarrer();
