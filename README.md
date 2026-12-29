# Kenneth og Marielles aksjeoversikt 2027 (med PC ↔ mobil-synk)

## Nye filer for sky-synk
- `package.json` – legger til `@netlify/blobs`
- `netlify/functions/state.js` – lagrer og henter porteføljen i Netlify Blobs
- `index.html` – synkroniserer automatisk ved åpning og lagring

## Slik legger du det ut på GitHub / Netlify
1. Pakk ut `aksjer-netlify-github-v2.zip`.
2. Erstatt filene i roten av GitHub-repoet ditt (`index.html`, `package.json`, `netlify.toml` og `netlify/`-mappen).
3. Commit og push til `main`. Netlify installerer `@netlify/blobs` og bygger automatisk.
