# Kenneth og Marielles aksjeoversikt 2027

Klar til publisering på GitHub + Netlify.

## Filstruktur
- `index.html` – selve nettsiden
- `netlify.toml` – Netlify-konfigurasjon
- `netlify/functions/quotes.js` – serverfunksjon som henter kurser fra Yahoo Finance med 10 min cache

## Slik legger du det ut på GitHub og oppdaterer Netlify
1. Pakk ut zip-filen og last opp innholdet (`index.html`, `netlify.toml` og `netlify/`-mappen) til roten av GitHub-repoet ditt.
2. Commit og push endringene til `main`-branchen.
3. Netlify oppdaterer siden automatisk så snart push er ferdig.
