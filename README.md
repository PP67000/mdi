# mdi

Petite application web personnelle, installable et utilisable hors ligne.

Ce dépôt ne contient que le programme, aucune donnée. L'application garde tout dans l'appareil et ne se connecte à aucun autre site (voir `Content-Security-Policy` dans `index.html`).

Changer `VERSION` dans `sw.js` à chaque mise en ligne. Bibliothèques dans `vendor/` : JSZip 3.10.1, jsPDF 2.5.1, PDF.js 3.11.174, Tesseract.js 5.1.1.

Essai local : `npx http-server .`
