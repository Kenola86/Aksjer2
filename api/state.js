// api/state.js - v23 med Blob-URL caching for å redusere Advanced Operations
import { put, head } from "@vercel/blob";

const BLOB_PATH = "aksjer-oversikt/portfolio-state-v2.json";

async function readExistingState() {
  // 🆒 Bruk head() istedenfor list() - raskere og mer presist
  try {
    const headResult = await head(BLOB_PATH);
    if (!headResult?.url) return { data: null, url: null };
    const resp = await fetch(`${headResult.url}?_=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) return { data: null, url: headResult.url };
    return { data: await resp.json(), url: headResult.url };
  } catch {
    return { data: null, url: null };
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    if (req.method === "GET") {
      const { data, url } = await readExistingState();
      if (!data) {
        return res.status(200).json({ exists: false, state: null, blobUrl: url });
      }
      // 🆒 Returner blobUrl slik frontend kan cache den
      return res.status(200).json({ exists: true, state: data, blobUrl: url });
    }

    if (req.method === "POST" || req.method === "PUT") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (!payload || !Array.isArray(payload.holdings)) {
        return res.status(400).json({ error: "Ugyldig payload – mangler holdings-liste." });
      }

      // Conflict-sjekk via head() (1 Advanced op)
      const { data: existing } = await readExistingState();
      const existingMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0;
      const clientBaseMs = payload.baseUpdatedAt ? Date.parse(payload.baseUpdatedAt) : 0;

      if (!payload.force && existing && existingMs > 0 && clientBaseMs > 0 && existingMs > clientBaseMs) {
        return res.status(409).json({
          conflict: true,
          message: "Skyen har nyere endringer enn enheten din.",
          state: existing
        });
      }

      // Lagre ALLE felt
      const toSave = {
        schemaVersion: payload.schemaVersion || 23,
        scenario: Number(payload.scenario) || 1,
        holdings: payload.holdings,
        funds: Array.isArray(payload.funds) ? payload.funds : [],
        fundDeposits: Array.isArray(payload.fundDeposits) ? payload.fundDeposits : [],
        transactions: Array.isArray(payload.transactions) ? payload.transactions : [],
        askTaxFreeRemaining: payload.askTaxFreeRemaining ?? 0,
        askTaxFreeSetDate: payload.askTaxFreeSetDate || null,
        askScreeningRate: payload.askScreeningRate ?? 0.024,
        askPortfolioStart: payload.askPortfolioStart || "2023-01-01",
        wealthItems: Array.isArray(payload.wealthItems) ? payload.wealthItems : [],
        wealthItemsUpdatedAt: payload.wealthItemsUpdatedAt || 0,
        calcSettings: payload.calcSettings || {
          likningPrimary: 25, likningSecondary: 100, likningProperty: 100,
          likningAsk: 80, likningOther: 100,
          wealthTaxThreshold: 1700000, wealthTaxBracket: 20000000,
          wealthTaxRateLow: 1.1, wealthTaxRateHigh: 1.3,
          askWithdrawalTax: 37.84
        },
        calcSettingsUpdatedAt: payload.calcSettingsUpdatedAt || 0,
        wealthHistory: Array.isArray(payload.wealthHistory) ? payload.wealthHistory : [],
        lastHistorySnapshot: payload.lastHistorySnapshot || null,
        watchlist: Array.isArray(payload.watchlist) ? payload.watchlist : [],
        watchlistPeriods: payload.watchlistPeriods || {},
        updatedAt: new Date().toISOString()
      };

      // 🆒 put() returnerer URL-en vi kan cache
      const putResult = await put(BLOB_PATH, JSON.stringify(toSave), {
        access: "public",
        addRandomSuffix: false,
        contentType: "application/json",
        cacheControlMaxAge: 0
      });

      return res.status(200).json({ 
        ok: true, 
        updatedAt: toSave.updatedAt, 
        state: toSave,
        blobUrl: putResult.url  // 🆒 Returner URL for caching
      });
    }

    return res.status(405).json({ error: "Metode ikke støttet" });
  } catch (err) {
    return res.status(500).json({
      error: "Kunne ikke koble til Vercel Blob.",
      details: err.message
    });
  }
}
