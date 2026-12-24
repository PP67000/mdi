# mdi (Cloudflare)

Petite application web personnelle. Les données sont dans le compte Cloudflare de la personne qui l'installe : D1 pour les fiches, KV pour les fichiers joints.

- `src/worker.js` : connexion par mot de passe (`APP_PASSWORD`, secret du Worker) et synchronisation.
- `public/` : l'application. Changer `VERSION` dans `public/sw.js` à chaque mise en ligne.

Mot de passe oublié : dans Cloudflare, Workers & Pages, `mdi-cloud`, Settings, Variables and Secrets, remplacer `APP_PASSWORD`. Tous les appareils devront se reconnecter.

Essai local : créer `.dev.vars` avec `APP_PASSWORD=...`, puis `npm run dev`.
