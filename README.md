# Kenneth og Marielles aksjeoversikt 2027 (v6)

## Nytt i v6
- **Rettet synk-logikk (PC ↔ mobil):**
  - `netlify/functions/state.js` bruker nå `baseUpdatedAt` / `updatedAt` konfliktvern (`HTTP 409`). En mobil eller PC med eldre data kan ikke lenger overskrive nyere endringer i Netlify Blobs.
  - `fetchQuotes()` lagrer kun kurser lokalt (`saveState(false, true)`) og skriver ikke gammel beholdning tilbake til skyen.
  - Tydelige feilmeldinger i statuslinjen hvis sky-synk feiler.
- **Porteføljeutvikling (dag, uke, måned og år):**
  - `netlify/functions/quotes.js` henter 1 års daglig historikk (`range=1y&interval=1d`) fra Yahoo Finance.
  - Nytt kort i `index.html` viser økning i **% og kroner** per **1 dag, 1 uke, 1 måned og 1 år** for **Totalt**, **Kenneth**, **Marielle** og hvert enkelt selskap.
