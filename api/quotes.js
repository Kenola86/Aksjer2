// Vercel Serverless Function: api/quotes.js
// Henter siste aksjekurs + historisk avkastning (1 dag, 1 uke, 1 måned, 1 år)
// med multi-host fallback (query1/query2 + Stooq fallback for .OL) og robust historikkberegning.

const CACHE_TTL_MS = 15 * 60 * 1000;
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
  try {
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
  } catch (err) {
    console.warn("Kunne ikke hente Yahoo crumb:", err.message);
    return { cookie: null, crumb: null, fetchedAt: now };
  }
}

// FORBEDRET: findCloseDaysAgo med tolerance for handelsdager
function findCloseDaysAgo(timestamps, closes, targetDaysAgo, fallbackPrice, toleranceDays = 2) {
  if (!Array.isArray(timestamps) || !Array.isArray(closes) || !timestamps.length || !closes.length) {
    console.log(`[findCloseDaysAgo] Tomme arrays for targetDaysAgo=${targetDaysAgo}, bruker fallback=${fallbackPrice}`);
    return fallbackPrice;
  }

  const nowSec = timestamps[timestamps.length - 1];
  const targetSec = nowSec - targetDaysAgo * 86400;

  // Samle alle gyldige kandidater med deres tidsdifferanse
  const candidates = [];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    if (typeof c !== "number" || Number.isNaN(c) || c <= 0) continue;
    const daysAgo = (nowSec - timestamps[i]) / 86400;
    candidates.push({ close: c, daysAgo, timestamp: timestamps[i] });
  }

  if (!candidates.length) {
    console.log(`[findCloseDaysAgo] Ingen gyldige kandidater for targetDaysAgo=${targetDaysAgo}`);
    return fallbackPrice;
  }

  // Finn nærmeste close til targetDaysAgo
  let best = null;
  let bestDiff = Infinity;
  for (const cand of candidates) {
    const diff = Math.abs(cand.daysAgo - targetDaysAgo);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = cand;
    }
  }

  // Hvis nærmeste er innenfor tolerance, bruk den
  if (bestDiff <= toleranceDays) {
    console.log(`[findCloseDaysAgo] targetDaysAgo=${targetDaysAgo}, fant close ${best.close} (${best.daysAgo.toFixed(1)} dager tilbake, diff=${bestDiff.toFixed(1)})`);
    return best.close;
  }

  // Fallback: søk etter siste close <= targetSec
  for (let i = timestamps.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (typeof c !== "number" || Number.isNaN(c) || c <= 0) continue;
    if (timestamps[i] <= targetSec) {
      console.log(`[findCloseDaysAgo] targetDaysAgo=${targetDaysAgo}, fallback til close ${c} (${((nowSec - timestamps[i]) / 86400).toFixed(1)} dager tilbake)`);
      return c;
    }
  }

  console.log(`[findCloseDaysAgo] targetDaysAgo=${targetDaysAgo}, bruker fallback=${fallbackPrice} (nærmeste var ${bestDiff.toFixed(1)} dager unna)`);
  return fallbackPrice;
}

function buildPerf(price, prevDay, prevWeek, prevMonth, prev3m, prev6m, prevYear) {
  const calc = (ref) => ({
    refPrice: typeof ref === "number" && ref > 0 ? ref : null,
    changeKr: typeof ref === "number" && ref > 0 ? price - ref : null,
    changePct: typeof ref === "number" && ref > 0 ? ((price - ref) / ref) * 100 : null
  });
  return {
    day: calc(prevDay),
    week: calc(prevWeek),
    month: calc(prevMonth),
    m3: calc(prev3m),
    m6: calc(prev6m),
    year: calc(prevYear)
  };
}

async function fetchYahooChartRange(symbol, range = "1y") {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  let lastErr = null;
  let data = null;

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}&interval=1d&includePrePost=false`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept": "application/json"
        }
      });
      if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
      data = await res.json();
      if (data?.chart?.result?.[0]) break;
    } catch (err) {
      lastErr = err;
    }
  }

  const result = data?.chart?.result?.[0];
  if (!result) throw lastErr || new Error("Ingen kursdata fra Yahoo");

  const meta = result.meta || {};
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : [];
  const closes = result.indicators?.quote?.[0]?.close || [];

  const validCloses = [];
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i];
    if (typeof c === "number" && !Number.isNaN(c) && c > 0) {
      validCloses.push({ idx: i, ts: timestamps[i] || 0, close: c });
    }
  }

  const lastEntry = validCloses.length ? validCloses[validCloses.length - 1] : null;

  // Bruk siste sluttkurs som primærpris
  const price = lastEntry ? lastEntry.close :
    (typeof meta.regularMarketPrice === "number" && meta.regularMarketPrice > 0 ? meta.regularMarketPrice : null);

  if (typeof price !== "number" || Number.isNaN(price) || price <= 0) {
    throw new Error("Ugyldig kurs");
  }

  // Forenklet prevDay-logikk
  let prevDay = null;
  if (validCloses.length >= 2) {
    prevDay = validCloses[validCloses.length - 2].close;
  } else if (typeof meta.chartPreviousClose === "number" && meta.chartPreviousClose > 0) {
    prevDay = meta.chartPreviousClose;
  } else if (typeof meta.previousClose === "number" && meta.previousClose > 0) {
    prevDay = meta.previousClose;
  } else {
    prevDay = price;
  }

  // FORBEDRET: Bruk tolerance for alle perioder
  const prevWeek = findCloseDaysAgo(timestamps, closes, 7, prevDay, 2);
  const prevMonth = findCloseDaysAgo(timestamps, closes, 30, prevWeek, 3);
  const prev3m = findCloseDaysAgo(timestamps, closes, 90, prevMonth, 5);
  const prev6m = findCloseDaysAgo(timestamps, closes, 182, prev3m, 7);
  const prevYear = findCloseDaysAgo(timestamps, closes, 365, prev6m, 10);

  // Logging for debugging
  console.log(`[${symbol}] price=${price}, prevDay=${prevDay}, prevWeek=${prevWeek}, prevMonth=${prevMonth}`);
  console.log(`[${symbol}] validCloses.length=${validCloses.length}, timestamps.length=${timestamps.length}`);

  const change = price - prevDay;
  const changePercent = prevDay > 0 ? (change / prevDay) * 100 : 0;

  return {
    symbol,
    price,
    previousClose: prevDay,
    change,
    changePercent,
    currency: meta.currency || "NOK",
    marketState: meta.marketState || null,
    updatedAt: Date.now(),
    source: "Yahoo Finance",
    hasHistory: validCloses.length >= 2,
    perf: buildPerf(price, prevDay, prevWeek, prevMonth, prev3m, prev6m, prevYear)
  };
}

async function fetchStooqFallback(symbol) {
  const ticker = symbol.toUpperCase().replace(/\.OL$/, "").toLowerCase();
  const stooqSym = `${ticker}.no`;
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
  const prevWeek = findCloseDaysAgo(timestamps, closes, 7, prevDay, 2);
  const prevMonth = findCloseDaysAgo(timestamps, closes, 30, prevWeek, 3);
  const prev3m = findCloseDaysAgo(timestamps, closes, 90, prevMonth, 5);
  const prev6m = findCloseDaysAgo(timestamps, closes, 180, prev3m, 7);
  const prevYear = findCloseDaysAgo(timestamps, closes, 365, prev6m, 10);

  return {
    symbol,
    price,
    previousClose: prevDay,
    currency: "NOK",
    updatedAt: Date.now(),
    source: "Stooq",
    hasHistory: rows.length >= 2,
    perf: buildPerf(price, prevDay, prevWeek, prevMonth, prev3m, prev6m, prevYear)
  };
}

async function fetchYahooAnalysis(symbol) {
  const { cookie, crumb } = await getYahooCrumb();
  if (!cookie || !crumb) {
    console.warn(`[${symbol}] Mangler Yahoo crumb, hopper over analysis`);
    return {};
  }
  try {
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
  } catch (err) {
    console.warn(`[${symbol}] Kunne ikke hente analysis:`, err.message);
    return {};
  }
}

export default async function handler(req, res) {
  const raw = req.query?.symbols || "";
  const forceRefresh = req.query?.force === "1";
  const symbols = [...new Set(raw.split(",").map(s => s.trim().toUpperCase()).filter(Boolean))];

  if (!symbols.length) {
    return res.status(400).json({ error: "Mangler symbols-parameter" });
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
        } catch (yahooErr) {
          console.warn(`[${symbol}] Yahoo feilet, prøver Stooq fallback:`, yahooErr.message);
          base = await fetchStooqFallback(symbol);
        }
        let analysis = {};
        try {
          analysis = await fetchYahooAnalysis(symbol);
        } catch (analysisErr) {
          console.warn(`[${symbol}] Analysis feilet:`, analysisErr.message);
        }
        const merged = { ...base, ...analysis };
        cache.set(symbol, merged);
        quotes[symbol] = merged;
      } catch (err) {
        console.error(`[${symbol}] Fullstendig feil:`, err.message);
        if (cached) quotes[symbol] = { ...cached, stale: true };
        errors.push({ symbol, error: err.message });
      }
    })
  );

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ quotes, errors, fetchedAt: now });
}
