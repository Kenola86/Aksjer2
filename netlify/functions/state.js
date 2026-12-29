// Netlify Function: netlify/functions/state.js
// Lagrer og henter porteføljen i Netlify Blobs med tidsstempel-sjekk (konfliktvern).
// Hindrer at en enhet med eldre data overskriver nyere endringer fra PC/mobil.

const STORE_NAME = "aksjer-oversikt-store";
const KEY = "portfolio-state-v2";

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store, no-cache, must-revalidate"
  };

  try {
    const { getStore } = await import("@netlify/blobs");
    const store = getStore(STORE_NAME);

    if (event.httpMethod === "GET") {
      const data = await store.get(KEY, { type: "json" });
      if (!data) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ exists: false, state: null })
        };
      }
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ exists: true, state: data })
      };
    }

    if (event.httpMethod === "POST" || event.httpMethod === "PUT") {
      const payload = JSON.parse(event.body || "{}");
      if (!payload || !Array.isArray(payload.holdings)) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Ugyldig payload – mangler holdings-liste." })
        };
      }

      const existing = await store.get(KEY, { type: "json" });
      const existingMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0;
      const clientBaseMs = payload.baseUpdatedAt ? Date.parse(payload.baseUpdatedAt) : 0;

      // Konfliktvern: Hvis skyen har nyere endringer enn det klienten bygde på,
      // returner 409 Conflict sammen med nyeste sky-state (med mindre force: true).
      if (!payload.force && existing && existingMs > 0 && clientBaseMs > 0 && existingMs > clientBaseMs) {
        return {
          statusCode: 409,
          headers,
          body: JSON.stringify({
            conflict: true,
            message: "Skyen har nyere endringer enn enheten din. Synkroniserer nyeste versjon.",
            state: existing
          })
        };
      }

      const toSave = {
        schemaVersion: 2,
        scenario: Number(payload.scenario) || 1,
        holdings: payload.holdings,
        updatedAt: new Date().toISOString()
      };

      await store.setJSON(KEY, toSave);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ ok: true, updatedAt: toSave.updatedAt, state: toSave })
      };
    }

    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Metode ikke støttet" })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Kunne ikke koble til Netlify Blobs.",
        details: err.message
      })
    };
  }
};
