// Netlify Function: netlify/functions/quotes.js
// Henter siste aksjekurs + historisk avkastning (1 dag, 1 uke, 1 måned, 1 år)
// samt analytikeranbefaling og kursmål fra Yahoo Finance.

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
  if (!res2.ok) throw new Error(`Crumb HTTP ${res2.status}`);
  const crumb = (await res2.text()).trim();
  yahooAuth = { cookie, crumb, fetchedAt: now };
  return yahooAuth;
}

function findCloseDaysAgo(timestamps, closes, targetDaysAgo, fallbackPrice) {
  if (!timestamps.length || !closes.length) return fallbackPrice;
  const nowSec = timestamps[timestamps.length - 1];
  const targetSec = nowSec - targetDaysAgo * 86400;

  let chosen = null;
  for (let i = timestamps.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (typeof c !== "number" || Number.isNaN(c)) continue;
    if (timestamps[i] <= targetSec) {
      chosen = c;
      break;
    }
  }
  if (chosen !== null) return chosen;
  // Hvis aksjen har kortere historikk enn 1 år, bruk første gyldige sluttkurs
  for (let i = 0; i < closes.length; i++) {
    if (typeof closes[i] === "number" && !Number.isNaN(closes[i])) return closes[i];
  }
  return fallbackPrice;
}

async function fetchYahooChart(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.1)",
      "Accept": "application/json"
    }
  });
  if (!res.ok) throw new Error(`Yahoo chart HTTP ${res.status}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  const meta = result?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") {
    throw new Error("Manglende prisdata");
  }

  const price = meta.regularMarketPrice;
  const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const rawCloses = result?.indicators?.quote?.[0]?.close || [];

  // 1 dag: bruk meta.chartPreviousClose / previousClose hvis tilgjengelig, ellers nest siste sluttkurs
  let prevDay = typeof meta.previousClose === "number" ? meta.previousClose : null;
  if (prevDay === null && rawCloses.length >= 2) {
    for (let i = rawCloses.length - 2; i >= 0; i--) {
      if (typeof rawCloses[i] === "number" && !Number.isNaN(rawCloses[i])) {
        prevDay = rawCloses[i];
        break;
      }
    }
  }
  if (prevDay === null) prevDay = price;

  const prevWeek = findCloseDaysAgo(timestamps, rawCloses, 7, prevDay);
  const prevMonth = findCloseDaysAgo(timestamps, rawCloses, 30, prevWeek);
  const prevYear = findCloseDaysAgo(timestamps, rawCloses, 365, prevMonth);

  const calc = (ref) => ({
    refPrice: ref,
    changeKr: ref > 0 ? price - ref : 0,
    changePct: ref > 0 ? ((price - ref) / ref) * 100 : 0
  });

  return {
    symbol,
    price,
    previousClose: prevDay,
    currency: meta.currency || "NOK",
    updatedAt: Date.now(),
    perf: {
      day: calc(prevDay),
      week: calc(prevWeek),
      month: calc(prevMonth),
      year: calc(prevYear)
    }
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
  return {
    recommendation: REC_MAP[recKey] || null,
    targetPrice: typeof fd.targetMeanPrice?.raw === "number" ? fd.targetMeanPrice.raw : null,
    analystCount: typeof fd.numberOfAnalystOpinions?.raw === "number" ? fd.numberOfAnalystOpinions.raw : null,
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
        } catch (_) {}
        const merged = { ...base, ...analysis };
        cache.set(symbol, merged);
        quotes[symbol] = merged;
      } catch (err) {
        if (cached) quotes[symbol] = { ...cached, stale: true };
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
