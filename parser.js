/* Lecture d'un ticket ou d'une facture à partir de son texte.
   Mêmes règles que ReceiptParser.kt dans l'app Android. */
{
const AMOUNT = /(^|[^\d.,])(\d{1,3}(?:[ .\u00a0\u202f]\d{3})+|\d+)\s?[.,]\s?(\d{2})(?!\d)/g;
const DATE = /(^|\D)(\d{1,2})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{4}|\d{2})(?!\d)/g;
// Mots-clés d'un total, du plus fiable au moins fiable
const TOTAL = ['net a payer', 'net à payer', 'total ttc', 'montant ttc', 'a payer', 'à payer', 'total', 'montant', 'somme', 'carte bancaire', 'cb', 'ttc'];
const IGNORE = ['tva', 'ht', 'rendu', 'monnaie', 'remise', 'economie', 'économie', 'fidelite', 'fidélité', 'sous-total', 'sous total'];
const SHOPS = {
  Courses: ['carrefour', 'leclerc', 'auchan', 'lidl', 'aldi', 'intermarche', 'intermarché', 'super u', 'hyper u', 'monoprix', 'franprix', 'casino', 'netto', 'match', 'cora', 'picard', 'grand frais', 'biocoop', 'boulangerie'],
  Carburant: ['total energies', 'totalenergies', 'esso', 'shell', 'bp ', 'avia', 'station', 'carburant', 'gazole', 'sp95', 'sp98'],
  Restaurant: ['restaurant', 'brasserie', 'mcdonald', 'burger king', 'kfc', 'pizza', 'café', 'cafe', 'bar ', 'quick'],
  Santé: ['pharmacie', 'médecin', 'medecin', 'docteur', 'dentiste', 'optique', 'laboratoire'],
  Maison: ['leroy merlin', 'castorama', 'brico', 'ikea', 'conforama', 'but ', 'darty', 'boulanger', 'weldom', 'gamm vert', 'jardiland'],
  Vêtements: ['decathlon', 'kiabi', 'h&m', 'zara', 'celio', 'jules', 'intersport', 'go sport'],
  Transport: ['sncf', 'ratp', 'péage', 'peage', 'autoroute', 'parking', 'taxi', 'uber', 'cts'],
  Loisirs: ['cinema', 'cinéma', 'fnac', 'cultura', 'musée', 'musee', 'théâtre'],
};
const amounts = line => [...line.matchAll(AMOUNT)].map(m => Number(m[2].replace(/\D/g, '')) * 100 + Number(m[3])).filter(c => c >= 1 && c <= 1e7);
const findAmount = lines => {
  for (const kw of TOTAL) for (const [i, line] of lines.entries()) {
    const low = line.toLowerCase();
    if (!low.includes(kw) || (IGNORE.some(w => low.includes(w)) && !low.includes('ttc'))) continue;
    const here = amounts(line); if (here.length) return Math.max(...here);
    const next = amounts(lines[i + 1] || ''); if (next.length) return Math.max(...next);
  }
  const all = lines.flatMap(amounts);
  return all.length ? Math.max(...all) : null;
};
const findDate = (text, today) => {
  const year = Number(today.slice(0, 4));
  for (const m of text.matchAll(DATE)) {
    const y = m[4].length === 2 ? 2000 + Number(m[4]) : Number(m[4]), mo = Number(m[3]), d = Number(m[2]), t = new Date(y, mo - 1, d);
    if (t.getMonth() !== mo - 1 || t.getDate() !== d) continue;
    const s = y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    if (s <= today && s > (year - 5) + today.slice(4)) return s;
  }
  return null;
};
const findMerchant = lines => {
  const known = Object.values(SHOPS).flat().map(s => s.trim());
  const hit = lines.slice(0, 15).find(l => known.some(k => l.toLowerCase().includes(k))) ||
    lines.slice(0, 5).find(l => (l.match(/\p{L}/gu) || []).length >= 3 && !/ticket|bienvenue|facture|tel/i.test(l));
  return hit ? hit.slice(0, 40) : '';
};
globalThis.parseReceipt = (text, today) => {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean), low = text.toLowerCase();
  return { amountCents: findAmount(lines), date: findDate(text, today), merchant: findMerchant(lines), category: Object.keys(SHOPS).find(c => SHOPS[c].some(k => low.includes(k))) || null };
};
}
