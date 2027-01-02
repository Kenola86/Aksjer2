// api/state.js - Optimalisert for minimal Blob Advanced Operations
// GET bruker direkte URL (Simple op), PUT bruker put() (1 Advanced op per save)
import { put, head } from "@vercel/blob";

const BLOB_PATH = "aksjer-oversikt/portfolio-state-v2.json";

// Hent Blob-URL fra miljøvariabel eller hardcode den
// Du finner URL-en i Vercel Dashboard → Storage → Blobs → din fil
const BLOB_URL = process.env.BLOB_URL || null;

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Access-Control-Allow-Origin", "*");

  try {
    if (req.method === "GET") {
      // 🆕 Strategi: Bruk direkte URL hvis tilgjengelig (kun Simple op)
      // Fallback til head() + list() hvis URL ikke er satt
      let blobUrl = BLOB_URL;

      if (!blobUrl) {
        // Fallback: bruk head() for å finne URL (1 Advanced op)
        try {
          const headResult = await head(BLOB_PATH);
          blobUrl = headResult?.url || null;
        } catch {
          blobUrl = null;
        }
      }

      if (!blobUrl) {
        return res.status(200).json({ exists: false, state: null, blobUrl: null });
      }

      // Hent data via direkte URL (Simple op - teller ikke mot Advanced kvote)
      const resp = await fetch(`${blobUrl}?_=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) {
        return res.status(200).json({ exists: false, state: null, blobUrl });
      }
      const data = await resp.json();
      return res.status(200).json({ exists: true, state: data, blobUrl });
    }

    if (req.method === "POST" || req.method === "PUT") {
      const payload = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      if (!payload || !Array.isArray(payload.holdings)) {
        return res.status(400).json({ error: "Ugyldig payload – mangler holdings-liste." });
      }

      // 🆕 Sjekk conflict via updatedAt istedenfor list() (spar 1 Advanced op)
      // Vi bruker head() istedenfor list() - head er fortsatt Advanced men raskere
      let existing = null;
      try {
        const headResult = await head(BLOB_PATH);
        if (headResult?.url) {
          const resp = await fetch(`${headResult.url}?_=${Date.now()}`, { cache: "no-store" });
          if (resp.ok) existing = await resp.json();
        }
      } catch {
        existing = null;
      }

      const existingMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0;
      const clientBaseMs = payload.baseUpdatedAt ? Date.parse(payload.baseUpdatedAt) : 0;

      if (!payload.force && existing && existingMs > 0 && clientBaseMs > 0 && existingMs > clientBaseMs) {
        return res.status(409).json({
          conflict: true,
          message: "Skyen har nyere endringer enn enheten din.",
          state: existing
        });
      }

      // Lagre ALLE felt fra frontend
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
      error: "Kunne ikke koble til Vercel Blob.",
      details: err.message
    });
  }
}
