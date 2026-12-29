// Netlify Function: netlify/functions/exday.js
// Henter utbyttekalender fra https://exday.no/utbyttekalender/ og returnerer
// måneder basert på BETALINGSDATO (med fallback til ex-dato kun hvis betalingsdato mangler).

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 timer cache
let cachedData = null;
let cachedAt = 0;

function extractMonthFromDateStr(str) {
  // Matcher dd.mm.yyyy eller yyyy-mm-dd
  if (!str) return null;
  const noMatch = str.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (noMatch) return parseInt(noMatch[2], 10);
  const isoMatch = str.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return parseInt(isoMatch[2], 10);
  return null;
}

function parseExdayHtml(html) {
  // Enkel parser for tabellrader fra exday.no/utbyttekalender/
  // Kolonner på siden: Aksje | Ex-dato | Kjøp senest | Utbytte/aksje | Yield | Betaling | Status | Frekvens | Sektor
  const map = {};
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    const cells = [];
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
      const text = cellMatch[1]
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      cells.push(text);
    }

    if (cells.length < 6) continue;
    const stockCol = cells[0];
    const exDateStr = cells[1];
    const divStr = cells[3];
    const payDateStr = cells[5];
    const freqStr = cells[7] || "";

    // Hent ticker (f.eks. "PEN" eller "BNOR")
    const tickerMatch = stockCol.match(/^([A-Z0-9]{2,6})/);
    if (!tickerMatch) continue;
    const ticker = tickerMatch[1].toUpperCase();

    const exMonth = extractMonthFromDateStr(exDateStr);
    const payMonth = extractMonthFromDateStr(payDateStr);

    // Prioriter BETALINGSDATO-måneden. Kun fallback til ex-måned hvis betaling mangler ("—" eller tom).
    const chosenMonth = payMonth || exMonth;
    const usedFallback = !payMonth && Boolean(exMonth);

    if (!map[ticker]) {
      map[ticker] = {
        ticker,
        payMonths: new Set(),
        exMonths: new Set(),
        chosenMonths: new Set(),
        hasFallback: false,
        frequency: freqStr || null,
        lastDividendText: divStr || null
      };
    }

    if (exMonth) map[ticker].exMonths.add(exMonth);
    if (payMonth) map[ticker].payMonths.add(payMonth);
    if (chosenMonth) map[ticker].chosenMonths.add(chosenMonth);
    if (usedFallback) map[ticker].hasFallback = true;
    if (!map[ticker].frequency && freqStr) map[ticker].frequency = freqStr;
  }

  // Konverter Sets til sorterte arrays
  const result = {};
  for (const [ticker, info] of Object.entries(map)) {
    result[ticker] = {
      ticker,
      months: Array.from(info.chosenMonths).sort((a, b) => a - b),
      payMonths: Array.from(info.payMonths).sort((a, b) => a - b),
      exMonths: Array.from(info.exMonths).sort((a, b) => a - b),
      source: info.payMonths.size > 0 ? "betalingsdato" : "ex-dato (fallback)",
      frequency: info.frequency,
      lastDividendText: info.lastDividendText
    };
  }
  return result;
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=3600"
  };

  try {
    const now = Date.now();
    if (!cachedData || now - cachedAt > CACHE_TTL_MS) {
      const res = await fetch("https://exday.no/utbyttekalender/", {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.0)",
          "Accept": "text/html"
        }
      });
      if (!res.ok) {
        throw new Error(`exday.no svarte med HTTP ${res.status}`);
      }
      const html = await res.text();
      cachedData = parseExdayHtml(html);
      cachedAt = now;
    }

    const rawSymbols = event.queryStringParameters?.symbols || "";
    const symbols = rawSymbols
      .split(",")
      .map(s => s.trim().toUpperCase().replace(/\.OL$/, ""))
      .filter(Boolean);

    if (symbols.length > 0) {
      const filtered = {};
      for (const sym of symbols) {
        if (cachedData[sym]) filtered[sym] = cachedData[sym];
      }
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          mode: "betalingsdato",
          updatedAt: new Date(cachedAt).toISOString(),
          data: filtered
        })
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        mode: "betalingsdato",
        updatedAt: new Date(cachedAt).toISOString(),
        data: cachedData
      })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Kunne ikke hente utbyttekalender fra exday.no",
        details: err.message
      })
    };
  }
};
