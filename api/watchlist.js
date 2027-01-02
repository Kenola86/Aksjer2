// api/watchlist.js - Henter historiske kurser fra Yahoo Finance
import { put, list } from "@vercel/blob";

const BLOB_PATH = "aksjer-oversikt/watchlist-cache.json";

async function readCache() {
  try {
    const { blobs } = await list({ prefix: BLOB_PATH, limit: 1 });
    if (!blobs || !blobs.length) return {};
    const resp = await fetch(`${blobs[0].url}?_=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) return {};
    return await resp.json();
  } catch { return {}; }
}

async function writeCache(data) {
  await put(BLOB_PATH, JSON.stringify(data), {
    access: "public",
    addRandomSuffix: false,
    contentType: "application/json",
    cacheControlMaxAge: 0
  });
}

async function fetchYahoo(symbol, range, interval) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`;
  const resp = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" }
  });
  if (!resp.ok) throw new Error(`Yahoo HTTP ${resp.status}`);
  const json = await resp.json();
  const result = json?.chart?.result?.[0];
  if (!result) throw new Error("Ingen data fra Yahoo");
  const timestamps = result.timestamp || [];
  const quotes = result.indicators?.quote?.[0] || {};
  const closes = quotes.close || [];
  const prevClose = result.meta?.chartPreviousClose ?? result.meta?.previousClose ?? closes[0];
  const currency = result.meta?.currency || "NOK";
  const shortName = result.meta?.shortName || symbol;
  const dataPoints = timestamps.map((t, i) => ({ t: t * 1000, c: closes[i] }));
  return { dataPoints, prevClose, currency, shortName, currentPrice: closes[closes.length - 1] };
}

function yahooRange(period) {
  const map = {
    "1d": { range: "1d", interval: "5m" },
    "1u": { range: "5d", interval: "30m" },
    "1m": { range: "1mo", interval: "1d" },
    "3m": { range: "3mo", interval: "1d" },
    "6m": { range: "6mo", interval: "1d" },
    "1y": { range: "1y", interval: "1wk" }
  };
  return map[period] || map["1m"];
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method === "OPTIONS") return res.status(200).end();

  try {
    if (req.method === "GET") {
      const symbol = (req.query.symbol || "").toUpperCase().trim();
      const period = req.query.period || "1m";
      if (!symbol) return res.status(400).json({ error: "Mangler symbol" });

      const cache = await readCache();
      const key = `${symbol}|${period}`;
      const cached = cache[key];
      const now = Date.now();
      // Cache i 5 minutter for intraday, 30 min for lengre perioder
      const maxAge = period === "1d" ? 5 * 60 * 1000 : 30 * 60 * 1000;
      if (cached && (now - cached.ts) < maxAge) {
        return res.status(200).json({ ...cached.data, cached: true });
      }

      const { range, interval } = yahooRange(period);
      const data = await fetchYahoo(symbol, range, interval);
      cache[key] = { ts: now, data };
      await writeCache(cache);
      return res.status(200).json({ ...data, cached: false });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
