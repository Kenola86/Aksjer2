// Netlify Function: netlify/functions/quotes.js
// Henter siste kurs + historisk avkastning (1 dag, 1 uke, 1 måned, 1 år)
// Støtter både .OL (aksjer) og .NO (fond) med robust fallback.

const CACHE_TTL_MS = 15 * 60 * 1000;
const cache = new Map();
let yahooAuth = { cookie: null, crumb: null, fetchedAt: 0 };

const REC_MAP = {
  strong_buy: "Sterk kjøp", buy: "Kjøp", hold: "Hold",
  underperform: "Selg", sell: "Selg", strong_sell: "Selg", none: null
};

async function getYahooCrumb() {
  const now = Date.now();
  if (yahooAuth.cookie && yahooAuth.crumb && now - yahooAuth.fetchedAt < 30 * 60 * 1000) {
    return yahooAuth;
  }
  try {
    const res1 = await fetch("https://fc.yahoo.com", {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
    });
    const setCookie = res1.headers.get("set-cookie");
    const cookie = setCookie ? setCookie.split(";")[0] : "";

    const res2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Cookie": cookie }
    });
    if (!res2.ok) throw new Error(`Crumb HTTP ${res2.status}`);
    const crumb = (await res2.text()).trim();
    yahooAuth = { cookie, crumb, fetchedAt: now };
    return yahooAuth;
  } catch (err) {
    // Hvis crumb-henting feiler, returner tom auth (Yahoo kan fungere uten)
    return { cookie: "", crumb: "", fetchedAt: now };
  }
}

function findCloseDaysAgo(timestamps, closes, targetDaysAgo, fallbackPrice) {
  if (!Array.isArray(timestamps) || !Array.isArray(closes) || !timestamps.length) {
    return fallbackPrice;
  }
  const nowSec = timestamps[timestamps.length - 1];
  const targetSec = nowSec - targetDaysAgo * 86400;

  for (let i = timestamps.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (typeof c !== "number" || Number.isNaN(c) || c <= 0) continue;
    if (timestamps[i] <= targetSec) return c;
  }
  return fallbackPrice;
}

function buildPerf(price, prevDay, prevWeek, prevMonth, prevYear) {
  const calc = (ref) => {
    if (typeof ref !== "number" || ref <= 0 || Number.isNaN(ref)) {
      return { refPrice: null, changeKr: null, changePct: null };
    }
    return {
      refPrice: ref,
      changeKr: price - ref,
      changePct: ((price - ref) / ref) * 100
    };
  };
  return {
    day: calc(prevDay),
    week: calc(prevWeek),
    month: calc(prevMonth),
    year: calc(prevYear)
  };
}

async function fetchYahooChartRange(symbol, range = "1y") {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  let lastErr = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Accept": "application/json,text/plain,*/*"
        }
      });
      if (!res.ok) throw new Error(`Yahoo ${host} HTTP ${res.status}`);
      const data = await res.json();
      const result = data?.chart?.result?.[0];
      const meta = result?.meta;
      if (!meta || typeof meta.regularMarketPrice !== "number") {
        throw new Error("Manglende prisdata");
      }

      const price = meta.regularMarketPrice;
      const timestamps = Array.isArray(result?.timestamp) ? result.timestamp : [];
      const rawCloses = result?.indicators?.quote?.[0]?.close || [];
      const adjCloses = result?.indicators?.adjclose?.[0]?.adjclose || [];
      const closes = rawCloses.some(v => typeof v === "number" && !Number.isNaN(v)) ? rawCloses : adjCloses;

      let lastSeriesClose = null;
      let prevSeriesClose = null;
      for (let i = closes.length - 1; i >= 0; i--) {
        const c = closes[i];
        if (typeof c !== "number" || Number.isNaN(c) || c <= 0) continue;
        if (lastSeriesClose === null) {
          lastSeriesClose = c;
        } else if (prevSeriesClose === null) {
          prevSeriesClose = c;
          break;
        }
      }

      const metaPrev = (typeof meta.previousClose === "number" && meta.previousClose > 0) ? meta.previousClose : null;
      let prevDay = null;
      if (lastSeriesClose !== null && Math.abs(price - lastSeriesClose) < 1e-6 && prevSeriesClose !== null) {
        prevDay = prevSeriesClose;
      } else if (lastSeriesClose !== null && Math.abs(price - lastSeriesClose) >= 1e-6) {
        prevDay = lastSeriesClose;
      } else if (metaPrev !== null) {
        prevDay = metaPrev;
      } else if (typeof meta.chartPreviousClose === "number" && meta.chartPreviousClose > 0) {
        prevDay = meta.chartPreviousClose;
      }

      const prevWeek = findCloseDaysAgo(timestamps, closes, 7, prevDay);
      const prevMonth = findCloseDaysAgo(timestamps, closes, 30, prevWeek);
      const prevYear = findCloseDaysAgo(timestamps, closes, 365, prevMonth);

      return {
        symbol,
        price,
        previousClose: prevDay ?? price,
        currency: meta.currency || "NOK",
        updatedAt: Date.now(),
        source: `Yahoo (${host})`,
        hasHistory: closes.filter(v => typeof v === "number" && !Number.isNaN(v)).length >= 2,
        perf: buildPerf(price, prevDay, prevWeek, prevMonth, prevYear)
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Kunne ikke hente Yahoo chart");
}

// OPPDATERT: Håndterer både .OL og .NO symboler
async function fetchStooqFallback(symbol) {
  let stooqSym;
  if (symbol.toUpperCase().endsWith(".OL")) {
    const ticker = symbol.toUpperCase().replace(/\.OL$/, "").toLowerCase();
    stooqSym = `${ticker}.no`;
  } else if (symbol.toUpperCase().endsWith(".NO")) {
    // For fond som allerede har .NO, bruk symbolet direkte (uten endring)
    stooqSym = symbol.toUpperCase().replace(/\.NO$/, ".no");
  } else {
    stooqSym = `${symbol.toLowerCase()}.no`;
  }

  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSym)}&i=d`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.2)" }
  });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const csv = await res.text();
  const lines = csv.trim().split(/\r?\n/).slice(1);
  const rows = [];
  for (const line of lines) {
    const parts = line.split(",");
    if (parts.length < 5) continue;
    const dateSec = Math.floor(Date.parse(parts[0]) / 1000);
    const close = Number(parts[4]);
    if (!Number.isNaN(dateSec) && !Number.isNaN(close) && close > 0) {
      rows.push({ dateSec, close });
    }
  }
  if (!rows.length) throw new Error("Ingen Stooq-historikk");

  const price = rows[rows.length - 1].close;
  const timestamps = rows.map(r => r.dateSec);
  const closes = rows.map(r => r.close);

  const prevDay = rows.length >= 2 ? rows[rows.length - 2].close : price;
  const prevWeek = findCloseDaysAgo(timestamps, closes, 7, prevDay);
  const prevMonth = findCloseDaysAgo(timestamps, closes, 30, prevWeek);
  const prevYear = findCloseDaysAgo(timestamps, closes, 365, prevMonth);

  return {
    symbol,
    price,
    previousClose: prevDay,
    currency: "NOK",
    updatedAt: Date.now(),
    source: "Stooq",
    hasHistory: rows.length >= 2,
    perf: buildPerf(price, prevDay, prevWeek, prevMonth, prevYear)
  };
}

async function fetchYahooAnalysis(symbol) {
  try {
    const { cookie, crumb } = await getYahooCrumb();
    if (!crumb) return {};
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=financialData&crumb=${encodeURIComponent(crumb)}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Cookie": cookie, "Accept": "application/json" }
    });
    if (!res.ok) return {};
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
  } catch (_) {
    return {};
  }
}

exports.handler = async (event) => {
  const raw = event.queryStringParameters?.symbols || "";
  const forceRefresh = event.queryStringParameters?.force === "1";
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
      if (!forceRefresh && cached && now - cached.updatedAt < CACHE_TTL_MS && cached.hasHistory) {
        quotes[symbol] = cached;
        return;
      }
      try {
        let base;
        try {
          base = await fetchYahooChartRange(symbol, "1y");
        } catch (_) {
          try {
            base = await fetchStooqFallback(symbol);
          } catch (stooqErr) {
            throw new Error(`Både Yahoo og Stooq feilet: ${stooqErr.message}`);
          }
        }
        let analysis = {};
        // Hent kun analyse for .OL-aksjer (fond har sjelden analyst data)
        if (symbol.endsWith(".OL")) {
          try { analysis = await fetchYahooAnalysis(symbol); } catch (_) {}
        }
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
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify({ quotes, errors, fetchedAt: now })
  };
};
