// Vercel Serverless Function: api/state.js
// Lagrer og henter porteføljen i Vercel Blob med tidsstempel-sjekk (konfliktvern).
// Krever at Vercel Blob er opprettet under Storage-fanen i Vercel.

import { put, list } from "@vercel/blob";

const BLOB_PATH = "aksjer-oversikt/portfolio-state-v2.json";

async function readExistingState() {
  const { blobs } = await list({ prefix: BLOB_PATH, limit: 1 });
  if (!blobs || !blobs.length) return null;
  const latest = blobs[0];
  const resp = await fetch(`${latest.url}?_=${Date.now()}`, { cache: "no-store" });
  if (!resp.ok) return null;
  return await resp.json();
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  try {
    if (req.method === "GET") {
      const data = await readExistingState();
      if (!data) {
        return res.status(200).json({ exists: false, state: null });
      }
      return res.status(200).json({ exists: true, state: data });
    }

    if (req.method === "POST" || req.method === "PUT") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (!payload || !Array.isArray(payload.holdings)) {
        return res.status(400).json({ error: "Ugyldig payload – mangler holdings-liste." });
      }

      const existing = await readExistingState();
      const existingMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0;
      const clientBaseMs = payload.baseUpdatedAt ? Date.parse(payload.baseUpdatedAt) : 0;

      if (!payload.force && existing && existingMs > 0 && clientBaseMs > 0 && existingMs > clientBaseMs) {
        return res.status(409).json({
          conflict: true,
          message: "Skyen har nyere endringer enn enheten din. Synkroniserer nyeste versjon.",
          state: existing
        });
      }

      // 🆕 Lagre ALLE felt fra frontend (inkludert watchlist, wealthItems, calcSettings, wealthHistory)
      const toSave = {
        schemaVersion: payload.schemaVersion || 21,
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

      await put(BLOB_PATH, JSON.stringify(toSave), {
        access: "public",
        addRandomSuffix: false,
        contentType: "application/json",
        cacheControlMaxAge: 0
      });

      return res.status(200).json({ ok: true, updatedAt: toSave.updatedAt, state: toSave });
    }

    return res.status(405).json({ error: "Metode ikke støttet" });
  } catch (err) {
    return res.status(500).json({
      error: "Kunne ikke koble til Vercel Blob. Sjekk at Blob Store er koblet til prosjektet.",
      details: err.message
    });
  }
}
