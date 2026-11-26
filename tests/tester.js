/* Omni-Calories — © 2026 Ferrus Dantioch
   Licence : Creative Commons BY-NC-ND 4.0 (texte complet dans le fichier LICENSE)
   https://creativecommons.org/licenses/by-nc-nd/4.0/ */

/* ============================================================
   Tests automatiques d'Omni-Calories.
   Ils ouvrent l'application dans un vrai navigateur (Chromium, piloté
   par Playwright), font les gestes d'une personne (premier lancement,
   ajout d'un aliment, changement de quantité…) et vérifient les calculs.
   Rien n'est envoyé sur internet : la recherche Open Food Facts est
   remplacée par une fausse réponse fournie par le test.

   Lancer (Playwright doit être installé) :  node tests/tester.js
   ============================================================ */
'use strict';
const { lancer, section, verifier, nouvellePage, controlesCommuns } = require('./outils.js');

const texte = (p, sel) => p.$eval(sel, (el) => el.textContent.replace(/\s+/g, ' ').trim());

async function ajouterManuel(p, repas, { nom, quantite, calories, proteines = '0', glucides = '', lipides = '', ml = false }) {
  await p.click(`.btn-ajouter-repas[data-repas="${repas}"]`);
  await p.click('#btn-choix-manuel');
  await p.fill('#f-nom', nom);
  if (ml) await p.check('#form-ajout input[name="unite"][value="ml"]');
  await p.fill('#f-quantite', quantite);
  await p.fill('#f-calories', calories);
  await p.fill('#f-proteines', proteines);
  if (glucides) await p.fill('#f-glucides', glucides);
  if (lipides) await p.fill('#f-lipides', lipides);
  await p.click('#form-ajout [type="submit"]');
  await p.waitForTimeout(400);
}

lancer('Omni-Calories', async () => {
  await controlesCommuns({ serviceWorker: 'sw.js' });

  const { ctx, p } = await nouvellePage();
  await p.waitForTimeout(800);

  await section('Calculs (nombres à virgule, valeurs pour 100 g)', async () => {
    const r = await p.evaluate(() => ({
      virgule: lireNombre('54,4'), point: lireNombre('54.4'), espaces: lireNombre(' 54,4 '),
      lettres: Number.isNaN(lireNombre('abc')), negatif: Number.isNaN(lireNombre('-3')), deuxVirgules: Number.isNaN(lireNombre('5,4,4')),
      kcal: pourQuantite(539, 54.4), inconnu: pourQuantite(null, 100), affichage: formaterNombre(1234.56)
    }));
    verifier(r.virgule === 54.4 && r.point === 54.4 && r.espaces === 54.4, '« 54,4 », « 54.4 » et « 54,4 » avec espaces sont lus', r);
    verifier(r.lettres && r.negatif && r.deuxVirgules, 'texte, nombre négatif et « 5,4,4 » refusés');
    verifier(r.kcal === 293.2, '54,4 g à 539 kcal/100 g = 293,2 kcal', r.kcal);
    verifier(r.inconnu === null, 'une valeur inconnue reste inconnue (jamais 0)');
    verifier(r.affichage.replace(/\s/g, ' ') === '1 234,6', 'affichage à la française', r.affichage);
  });

  await section('Premier lancement : objectif du jour', async () => {
    verifier(await p.isVisible('#vue-onboarding'), 'l’écran d’accueil demande un objectif');
    await p.fill('#ob-calories', '2000');
    await p.fill('#ob-proteines', '100');
    await p.click('#form-onboarding [type="submit"]');
    await p.waitForTimeout(500);
    verifier(await p.isVisible('#vue-journal'), 'le journal du jour s’affiche');
    verifier((await texte(p, '#objectif-resume')).includes('2'), 'l’objectif est rappelé', await texte(p, '#objectif-resume'));
  });

  await section('Ajouter des aliments', async () => {
    await ajouterManuel(p, 'petit-dejeuner', { nom: 'Flocons d’avoine', quantite: '50', calories: '370', proteines: '13,5' });
    await ajouterManuel(p, 'dejeuner', { nom: 'Jus d’orange', quantite: '250', calories: '45', proteines: '0,7', ml: true });
    const kcal = await texte(p, '#calories-valeurs');
    // 50 g × 370/100 = 185 ; 250 ml × 45/100 = 112,5 → 297,5 kcal
    verifier(/297,5|298/.test(kcal), 'total : 185 + 112,5 = 297,5 kcal', kcal);
    const prot = await texte(p, '#proteines-valeurs');
    verifier(/8,5|8,6|9/.test(prot), 'protéines : 6,75 + 1,75 = 8,5 g', prot);
    const lignes = await p.$$eval('.liste-aliments li', (l) => l.map((x) => x.textContent.replace(/\s+/g, ' ')));
    verifier(lignes.some((l) => l.includes('ml')), 'le jus est compté en ml', lignes);
  });

  await section('Une saisie fausse est refusée avec un message', async () => {
    await p.click('.btn-ajouter-repas[data-repas="diner"]');
    await p.click('#btn-choix-manuel');
    await p.fill('#f-nom', 'Erreur');
    await p.fill('#f-quantite', 'beaucoup');
    await p.fill('#f-calories', '100');
    await p.fill('#f-proteines', '1');
    await p.press('#f-quantite', 'Enter');
    const msgQuantite = await p.$eval('#f-quantite', (c) => c.validationMessage);
    verifier(/nombre/i.test(msgQuantite), 'Entrée sur quantité invalide : « Saisissez un nombre… »', msgQuantite);

    await p.fill('#f-quantite', '100');
    await p.fill('#f-proteines', 'trop');
    await p.click('#form-ajout [type="submit"]');
    const msgProt = await p.$eval('#f-proteines', (c) => c.validationMessage);
    verifier(/nombre/i.test(msgProt), 'champ facultatif invalide bloqué aussi', msgProt);

    await p.click('#btn-annuler-ajout');
    await p.click('.btn-ajouter-repas[data-repas="diner"]');
    await p.click('#btn-choix-manuel');
    const msgReouverture = await p.$eval('#f-proteines', (c) => c.validationMessage);
    verifier(msgReouverture === '', 'la réouverture du dialogue efface les anciennes erreurs');
    await p.click('#btn-annuler-ajout');
  });

  await section('Navigation : pas de jour futur', async () => {
    const suivDesactive = await p.$eval('#btn-jour-suiv', (b) => b.disabled);
    verifier(suivDesactive, 'bouton ▶ désactivé sur aujourd’hui');
  });

  await section('Dépassement protéines vs calories et seuil configurable', async () => {
    await ajouterManuel(p, 'collation', { nom: 'Blanc de poulet', quantite: '400', calories: '110', proteines: '24' });
    // Total prot = 8,5 + 96 = 104,5 g (> objectif 100 g) ; kcal = 297,5 + 440 = 737,5 (< 2000 kcal)
    const protDepasse = await p.$eval('#proteines-remplissage', (el) => el.classList.contains('depassement'));
    verifier(!protDepasse, 'dépasser les protéines ne passe pas la barre en rouge danger');

    // Réglage du seuil d'alerte à 0 kcal et dépassement des 2000 kcal
    await p.click('#btn-modifier-objectif');
    await p.fill('#f-seuil-alerte', '0');
    await p.click('#form-objectif [type="submit"]');
    await p.waitForTimeout(300);

    await ajouterManuel(p, 'diner', { nom: 'Huile', quantite: '150', calories: '900', proteines: '0' });
    const kcalDepasse = await p.$eval('#calories-remplissage', (el) => el.classList.contains('depassement'));
    const bandeauVisible = await p.isVisible('#bandeau-depassement');
    verifier(kcalDepasse && bandeauVisible, 'seuil 0 kcal : barre rouge et bandeau de dépassement affichés');
  });

  await section('Extraction OCR (cas complexes)', async () => {
    const ocr = await p.evaluate(() => ({
      standard: extraireValeursNutritionnelles('Énergie 2255 kJ / 539 kcal\nMatières grasses 30,9 g\nGlucides 57,5 g\nProtéines 6,3 g'),
      paireSansUnite: extraireValeursNutritionnelles('Énergie (kJ/kcal) 2255 / 539\nProtéines pour 100 g\n6,3 g'),
      kjSeul: extraireValeursNutritionnelles('Énergie 418,4 kJ\nProtéines 10 g')
    }));
    verifier(ocr.standard.calories === 539 && ocr.standard.lipides === 30.9 && ocr.standard.glucides === 57.5 && ocr.standard.proteines === 6.3, 'étiquette standard extraite', ocr.standard);
    verifier(ocr.paireSansUnite.calories === 539 && ocr.paireSansUnite.proteines === 6.3, 'paire kJ/kcal sans unité et "pour 100 g" ignoré', ocr.paireSansUnite);
    verifier(ocr.kjSeul.calories === 100 && ocr.kjSeul.proteines === 10, 'kJ seul converti en kcal', ocr.kjSeul);
  });

  await section('Vue Tendances et retour au journal', async () => {
    await p.click('#btn-vue-tendances');
    await p.waitForTimeout(400);
    const barres = await p.$$eval('#graphique-tendances .colonne-tendance', (cols) => cols.map((c) => ({
      date: c.dataset.date,
      valeur: c.querySelector('.valeur-tendance').textContent.trim(),
      nonVide: c.querySelector('.barre-tendance').classList.contains('non-vide')
    })));
    verifier(barres.length === 7, '7 colonnes affichées dans Tendances', barres.length);
    verifier(barres.some((b) => b.valeur === '—' && !b.nonVide), 'jour à 0 kcal affiché « — » sans trait vert', barres[0]);
    verifier(barres[6].nonVide && Number(barres[6].valeur) > 2000, 'aujourd’hui affiche sa valeur numérique', barres[6]);

    // Clic sur hier dans Tendances → bascule vers le Journal à la date d'hier
    await p.click(`#graphique-tendances .colonne-tendance[data-date="${barres[5].date}"]`);
    await p.waitForTimeout(300);
    verifier(await p.isVisible('#vue-journal') && (await texte(p, '#btn-jour-txt')) === 'Hier', 'clic sur un jour dans Tendances ouvre ce jour dans le Journal');
    await p.click('#btn-jour-txt');
    await p.waitForTimeout(300);
  });

  await section('Les données restent après fermeture', async () => {
    await p.reload();
    await p.waitForTimeout(1000);
    verifier(!(await p.isVisible('#vue-onboarding')), 'pas de nouvel écran d’accueil');
    verifier(/2/.test(await texte(p, '#calories-valeurs')), 'le total du jour est conservé');
  });

  await section('IndexedDB v2 : magasins recettes et hydratation', async () => {
    const magasins = await p.evaluate(() => Array.from(BDD.base.objectStoreNames).sort());
    const attendus = ['hydratation', 'journal', 'objectifs', 'parametres', 'produits', 'recettes'];
    verifier(JSON.stringify(magasins) === JSON.stringify(attendus), 'les 6 magasins IndexedDB v2 existent', magasins);
  });

  await section('Annulation rapide lors de la suppression', async () => {
    const nbAvant = await p.$$eval('.ligne-aliment', (els) => els.length);
    await p.click('.ligne-aliment .btn-supprimer');
    await p.waitForTimeout(300);
    const nbApresSuppr = await p.$$eval('.ligne-aliment', (els) => els.length);
    const toastVisible = await p.isVisible('#toast-annulation');
    verifier(nbApresSuppr === nbAvant - 1 && toastVisible, 'entrée supprimée et toast d’annulation visible', { nbAvant, nbApresSuppr, toastVisible });

    await p.click('#btn-annuler-suppression');
    await p.waitForTimeout(300);
    const nbApresAnnul = await p.$$eval('.ligne-aliment', (els) => els.length);
    const toastCache = !(await p.isVisible('#toast-annulation'));
    verifier(nbApresAnnul === nbAvant && toastCache, 'annulation réinsère l’entrée et masque le toast', { nbAvant, nbApresAnnul, toastCache });
  });

  await section('Modification complète dans #dialogue-detail', async () => {
    await p.click('.section-repas[data-repas="petit-dejeuner"] .btn-detail');
    await p.waitForTimeout(200);
    await p.selectOption('#d-repas', 'collation');
    await p.click('#detail-edition-avancee summary');
    await p.fill('#d-nom', 'Avoine complète');
    await p.fill('#d-calories', '400');
    await p.fill('#d-proteines', '14');
    await p.fill('#d-glucides', '60');
    await p.fill('#d-lipides', '7');
    await p.fill('#d-quantite', '100');
    await p.waitForTimeout(150);

    const tableauTxt = await texte(p, '#detail-lignes');
    verifier(tableauTxt.includes('400 kcal') && tableauTxt.includes('60 g') && tableauTxt.includes('7 g'), 'tableau nutritionnel recalculé en direct', tableauTxt);

    await p.click('#form-detail [type="submit"]');
    await p.waitForTimeout(400);
    const nomsCollation = await p.$$eval('.section-repas[data-repas="collation"] .nom', (els) => els.map((e) => e.textContent));
    verifier(nomsCollation.includes('Avoine complète'), 'aliment déplacé vers Collation et renommé', nomsCollation);
  });

  await section('Catalogue local recherchable, repas types et copie de repas', async () => {
    // 1. Catalogue local recherchable (insensible aux accents / casse)
    await p.click('.btn-ajouter-repas[data-repas="petit-dejeuner"]');
    await p.waitForTimeout(200);
    await p.fill('#recherche-catalogue', 'flocons');
    await p.waitForTimeout(150);
    const nbResultats = await p.$$eval('#liste-catalogue .btn-choisir-catalogue', (els) => els.length);
    verifier(nbResultats >= 1, 'recherche catalogue trouve un produit sans tenir compte de la casse', nbResultats);
    await p.click('#liste-catalogue .btn-choisir-catalogue');
    await p.waitForTimeout(200);
    const focusQuantite = await p.evaluate(() => document.activeElement && document.activeElement.id === 'c-quantite');
    verifier(await p.isVisible('#dialogue-confirmation') && focusQuantite, 'clic catalogue ouvre confirmation avec focus sur quantité');
    await p.click('#btn-annuler-confirmation');
    await p.waitForTimeout(200);

    // 2. Sauver un repas comme repas type et l'utiliser
    await p.click('.section-repas[data-repas="collation"] .btn-sauver-recette');
    await p.waitForTimeout(200);
    await p.fill('#rc-nom', 'Collation test');
    await p.click('#form-creer-recette [type="submit"]');
    await p.waitForTimeout(300);

    await p.click('.btn-ajouter-repas[data-repas="petit-dejeuner"]');
    await p.waitForTimeout(200);
    const nbRecettes = await p.$$eval('#liste-recettes-choix .btn-choisir-recette', (els) => els.length);
    verifier(nbRecettes === 1, 'repas type affiché dans la fenêtre d’ajout', nbRecettes);
    const lignesAvantRecette = await p.$$eval('.section-repas[data-repas="petit-dejeuner"] .ligne-aliment', (els) => els.length);
    await p.click('#liste-recettes-choix .btn-choisir-recette');
    await p.waitForTimeout(400);
    const lignesApresRecette = await p.$$eval('.section-repas[data-repas="petit-dejeuner"] .ligne-aliment', (els) => els.length);
    verifier(lignesApresRecette > lignesAvantRecette, 'clic sur un repas type ajoute ses ingrédients au repas cible', { lignesAvantRecette, lignesApresRecette });

    // 3. Copier un repas d'hier
    await p.evaluate(async () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      const pad = (n) => String(n).padStart(2, '0');
      const hier = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      await BDD.ajouter('journal', {
        date: hier,
        repas: 'dejeuner',
        produitRef: null,
        nomAffiche: 'Pomme d’hier',
        quantiteGrammes: 150,
        unite: 'g',
        caloriesPour100g: 52,
        proteinesPour100g: 0.3,
        glucidesPour100g: 14,
        lipidesPour100g: 0.2,
        caloriesCalculees: 78,
        proteinesCalculees: 0.5,
        glucidesCalculees: 21,
        lipidesCalculees: 0.3
      });
    });

    await p.click('.btn-ajouter-repas[data-repas="dejeuner"]');
    await p.waitForTimeout(200);
    const txtCopie = await texte(p, '#btn-choix-copier-repas');
    verifier(txtCopie.includes('hier') && txtCopie.includes('1 aliment'), 'bouton copier affiche le résumé d’hier', txtCopie);
    await p.click('#btn-choix-copier-repas');
    await p.waitForTimeout(200);
    await p.click('#btn-confirmer-copier');
    await p.waitForTimeout(400);
    const nomsDej = await p.$$eval('.section-repas[data-repas="dejeuner"] .nom', (els) => els.map((e) => e.textContent));
    verifier(nomsDej.includes('Pomme d’hier'), 'copie du repas d’hier ajoutée au déjeuner', nomsDej);
  });

  await section('Objectifs glucides/lipides, répartition P/G/L et hydratation', async () => {
    await p.click('#btn-modifier-objectif');
    await p.waitForTimeout(200);
    await p.click('#objectif-options-avancees summary');
    await p.fill('#f-objectif-glucides', '220');
    await p.fill('#f-objectif-lipides', '70');
    await p.fill('#f-objectif-eau', '2000');
    await p.click('#form-objectif [type="submit"]');
    await p.waitForTimeout(400);

    verifier(await p.isVisible('#barre-glucides') && await p.isVisible('#barre-lipides'), 'barres glucides et lipides affichées');
    const repTxt = await texte(p, '#repartition-macros');
    verifier(/P \d+ % · G \d+ % · L \d+ %/.test(repTxt) && repTxt.includes('G :') && repTxt.includes('L :'), 'répartition P/G/L affichée', repTxt);

    // Hydratation
    verifier(await p.isVisible('#carte-hydratation'), 'carte hydratation visible');
    await p.click('#btn-eau-plus-250');
    await p.click('#btn-eau-plus-500');
    await p.waitForTimeout(250);
    verifier((await texte(p, '#hydratation-valeurs')).includes('750'), 'hydratation incrémentée à 750 ml', await texte(p, '#hydratation-valeurs'));
    await p.click('#btn-eau-moins');
    await p.waitForTimeout(250);
    verifier((await texte(p, '#hydratation-valeurs')).includes('500'), 'hydratation décrémentée à 500 ml', await texte(p, '#hydratation-valeurs'));

    // Masquer l'hydratation avec 0 ml puis réactiver
    await p.click('#btn-modifier-objectif');
    await p.waitForTimeout(150);
    if (!(await p.$eval('#objectif-options-avancees', (d) => d.open))) {
      await p.click('#objectif-options-avancees summary');
    }
    await p.fill('#f-objectif-eau', '0');
    await p.click('#form-objectif [type="submit"]');
    await p.waitForTimeout(300);
    verifier(!(await p.isVisible('#carte-hydratation')), 'carte hydratation masquée si objectif eau = 0');
    await p.click('#btn-modifier-objectif');
    await p.waitForTimeout(150);
    if (!(await p.$eval('#objectif-options-avancees', (d) => d.open))) {
      await p.click('#objectif-options-avancees summary');
    }
    await p.fill('#f-objectif-eau', '2000');
    await p.click('#form-objectif [type="submit"]');
    await p.waitForTimeout(300);
  });

  await section('Tendances étendues : 30 jours, Protéines et zéro débordement', async () => {
    await p.click('#btn-vue-tendances');
    await p.waitForTimeout(300);
    await p.click('#btn-periode-30');
    await p.waitForTimeout(400);

    const nbCols30 = await p.$$eval('#graphique-tendances .colonne-tendance', (els) => els.length);
    const aMode30 = await p.$eval('#graphique-tendances', (el) => el.classList.contains('mode-30'));
    const debordGlobal = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const resume30 = await texte(p, '#tendances-resume');
    verifier(nbCols30 === 30 && aMode30, 'mode 30 jours affiche 30 colonnes avec .mode-30', { nbCols30, aMode30 });
    verifier(debordGlobal <= 0, 'mode 30 jours sans débordement global sur documentElement', debordGlobal);
    verifier(resume30.includes('moyenne 7 derniers j'), 'résumé 30 jours inclut la moyenne glissante sur 7 jours', resume30);

    await p.click('#btn-metrique-proteines');
    await p.waitForTimeout(300);
    const barresDangerProt = await p.$$eval('#graphique-tendances .barre-tendance.depassement', (els) => els.length);
    const resumeProt = await texte(p, '#tendances-resume');
    verifier(barresDangerProt === 0, 'en mode Protéines, aucune barre ne passe en rouge danger', barresDangerProt);
    verifier(resumeProt.includes('objectif protéines atteint'), 'en mode Protéines, le résumé compte les jours objectif atteint', resumeProt);

    await p.click('#btn-vue-journal');
    await p.waitForTimeout(300);
  });

  await section('Données : export JSON/CSV, passerelle recettes et import JSON', async () => {
    const fs = require('fs');
    await p.click('#btn-donnees');
    await p.waitForTimeout(200);

    const [dlJson] = await Promise.all([
      p.waitForEvent('download'),
      p.click('#btn-exporter-json')
    ]);
    const cheminJson = await dlJson.path();
    const sauvegarde = JSON.parse(fs.readFileSync(cheminJson, 'utf8'));
    verifier(
      sauvegarde.application === 'omni-calories' && sauvegarde.format === 2
      && Array.isArray(sauvegarde.recettes) && Array.isArray(sauvegarde.hydratation),
      'export JSON format 2 valide avec tous les magasins',
      { app: sauvegarde.application, format: sauvegarde.format }
    );

    const [dlCsv] = await Promise.all([
      p.waitForEvent('download'),
      p.click('#btn-exporter-csv')
    ]);
    const cheminCsv = await dlCsv.path();
    const csvBrut = fs.readFileSync(cheminCsv, 'utf8');
    verifier(
      csvBrut.startsWith('\uFEFFDate;Repas;Aliment;Quantité;Unité;Calories (kcal);Protéines (g);Glucides (g);Lipides (g)'),
      'export CSV UTF-8 BOM avec séparateur ; et colonnes attendues'
    );

    // Passerelle recettes (Omni-Cooking / Omni-Courses)
    await p.click('#btn-donnees-recettes');
    await p.waitForTimeout(200);
    const [dlRecette] = await Promise.all([
      p.waitForEvent('download'),
      p.click('.btn-exporter-recette')
    ]);
    const recetteJson = JSON.parse(fs.readFileSync(await dlRecette.path(), 'utf8'));
    verifier(recetteJson.application === 'omni-calories-recette', 'export recette JSON au format omni-calories-recette');

    await p.click('.btn-copier-omni-courses');
    await p.waitForTimeout(150);
    verifier((await texte(p, '#recettes-statut')).includes('Omni-Courses'), 'copie pour Omni-Courses confirmée');

    // Import d'une recette externe type Omni-Cooking
    await p.setInputFiles('#entree-import-recette', {
      name: 'omni-cooking-bowl.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        titre: 'Bowl Omni-Cooking',
        kcal: 1200,
        proteines: 60,
        glucides: 140,
        lipides: 40,
        portions: 2
      }), 'utf8')
    });
    await p.waitForTimeout(300);
    verifier((await texte(p, '#recettes-statut')).includes('Bowl Omni-Cooking'), 'import recette externe Omni-Cooking réussi');
    await p.click('#btn-fermer-recettes');
    await p.waitForTimeout(200);

    // Test import JSON (Remplacer tout avec confirmation)
    await p.click('#btn-donnees');
    await p.waitForTimeout(200);
    await p.setInputFiles('#entree-import-json', cheminJson);
    await p.waitForTimeout(200);
    verifier(await p.isVisible('#import-choix-mode'), 'import JSON propose Fusionner ou Remplacer');
    await p.click('#btn-import-remplacer');
    await p.click('#btn-confirmer-remplacer');
    await p.waitForTimeout(400);
    verifier((await texte(p, '#donnees-statut')).includes('remplacées'), 'remplacement JSON confirmé et effectué');
    await p.click('#btn-fermer-donnees');
    await p.waitForTimeout(200);

    const debordFinal = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    verifier(debordFinal <= 0, 'zéro débordement horizontal sur téléphone 390×844 après toutes les opérations', debordFinal);
  });

  await ctx.close();
});
