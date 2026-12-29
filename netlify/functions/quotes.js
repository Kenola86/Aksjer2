// Netlify Function: netlify/functions/quotes.js
// Henter siste aksjekurser + analytikeranbefaling (Kjøp/Hold/Selg) og kursmål fra Yahoo Finance.
// Bruker crumb/cookie-sesjon for quoteSummary (financialData), med fallback til ren chart-kurs.

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutter cache
const cache = new Map();
let yahooAuth = { cookie: null, crumb: null, fetchedAt: 0 };

const REC_MAP = {
  strong_buy: "Sterk kjøp",
  buy: "Kjøp",
  hold: "Hold",
  underperform: "Selg",
  sell: "Selg",
  strong_sell: "Selg",
  none: null
};

async function getYahooCrumb() {
  const now = Date.now();
  if (yahooAuth.cookie && yahooAuth.crumb && now - yahooAuth.fetchedAt < 30 * 60 * 1000) {
    return yahooAuth;
  }
  const res1 = await fetch("https://fc.yahoo.com", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
  });
  const setCookie = res1.headers.get("set-cookie");
  const cookie = setCookie ? setCookie.split(";")[0] : "";

  const res2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "Cookie": cookie
    }
  });
  if (!res2.ok) {
    throw new Error(`Crumb HTTP ${res2.status}`);
  }
  const crumb = (await res2.text()).trim();
  yahooAuth = { cookie, crumb, fetchedAt: now };
  return yahooAuth;
}

async function fetchYahooChart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.0)",
      "Accept": "application/json"
    }
  });
  if (!res.ok) throw new Error(`Yahoo chart HTTP ${res.status}`);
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

async function fetchYahooAnalysis(symbol) {
  const { cookie, crumb } = await getYahooCrumb();
  const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=financialData&crumb=${encodeURIComponent(crumb)}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "Cookie": cookie,
      "Accept": "application/json"
    }
  });
  if (!res.ok) throw new Error(`quoteSummary HTTP ${res.status}`);
  const data = await res.json();
  const fd = data?.quoteSummary?.result?.[0]?.financialData;
  if (!fd) return {};

  const recKey = (fd.recommendationKey || "").toLowerCase();
  const recommendation = REC_MAP[recKey] || null;
  const targetPrice = typeof fd.targetMeanPrice?.raw === "number" ? fd.targetMeanPrice.raw : null;
  const analystCount = typeof fd.numberOfAnalystOpinions?.raw === "number" ? fd.numberOfAnalystOpinions.raw : null;

  return {
    recommendation,
    targetPrice,
    analystCount,
    recommendationSource: "Yahoo Finance"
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
        const base = await fetchYahooChart(symbol);
        let analysis = {};
        try {
          analysis = await fetchYahooAnalysis(symbol);
        } catch (_) {
          // Beholder kurs selv om analytikerdata ikke er tilgjengelig for denne tickeren
        }
        const merged = { ...base, ...analysis };
        cache.set(symbol, merged);
        quotes[symbol] = merged;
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
