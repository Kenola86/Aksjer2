// Netlify Function: netlify/functions/quotes.js
// Henter siste aksjekurser fra Yahoo Finance med enkel in-memory cache og per-symbol feilrapportering.

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutter cache
const cache = new Map();

async function fetchYahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.0)",
      "Accept": "application/json"
    }
  });
  if (!res.ok) {
    throw new Error(`Yahoo HTTP ${res.status}`);
  }
  const data = await res.json();
  const meta = data?.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") {
    throw new Error("Manglende prisdata");
  }
  return {
    symbol,
    price: meta.regularMarketPrice,
    previousClose: meta.previousClose ?? null,
    currency: meta.currency || "NOK",
    updatedAt: Date.now()
  };
}

exports.handler = async (event) => {
  const raw = event.queryStringParameters?.symbols || "";
  const symbols = [...new Set(raw.split(",").map(s => s.trim().toUpperCase()).filter(Boolean))];

  if (!symbols.length) {
    return {
      statusCode: 400,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Mangler symbols-parameter" })
    };
  }

  const now = Date.now();
  const quotes = {};
  const errors = [];

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = cache.get(symbol);
      if (cached && now - cached.updatedAt < CACHE_TTL_MS) {
        quotes[symbol] = cached;
        return;
      }
      try {
        const q = await fetchYahooQuote(symbol);
        cache.set(symbol, q);
        quotes[symbol] = q;
      } catch (err) {
        if (cached) {
          quotes[symbol] = { ...cached, stale: true };
        }
        errors.push({ symbol, error: err.message });
      }
    })
  );

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=300"
    },
    body: JSON.stringify({ quotes, errors, fetchedAt: now })
  };
};
