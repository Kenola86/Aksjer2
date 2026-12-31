// Vercel Serverless Function: api/news.js
// Henter siste nyheter for aksjer i porteføljen via Yahoo Finance

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutter cache
const newsCache = new Map();

async function fetchYahooNews(symbol, count = 5) {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept": "application/json"
        }
      });
      if (!res.ok) continue;

      // Yahoo har et separat news-endpoint
      const newsUrl = `https://${host}/v1/finance/news?symbols=${encodeURIComponent(symbol)}&count=${count}`;
      const newsRes = await fetch(newsUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept": "application/json"
        }
      });
      if (!newsRes.ok) continue;
      const data = await newsRes.json();
      return data?.news || [];
    } catch (err) {
      continue;
    }
  }
  return [];
}

function timeAgo(timestamp) {
  const seconds = Math.floor((Date.now() / 1000) - timestamp);
  if (seconds < 60) return "akkurat nå";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min siden`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} timer siden`;
  return `${Math.floor(seconds / 86400)} dager siden`;
}

export default async function handler(req, res) {
  const raw = req.query?.symbols || "";
  const forceRefresh = req.query?.force === "1";
  const symbols = [...new Set(raw.split(",").map(s => s.trim().toUpperCase()).filter(Boolean))];

  if (!symbols.length) {
    return res.status(400).json({ error: "Mangler symbols-parameter" });
  }

  const now = Date.now();
  const allNews = [];
  const errors = [];

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = newsCache.get(symbol);
      if (!forceRefresh && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
        cached.items.forEach(item => allNews.push({ ...item, symbol }));
        return;
      }

      try {
        const items = await fetchYahooNews(symbol, 5);
        const mapped = items.map(item => ({
          title: item.title || "Uten tittel",
          link: item.link || item.url || "#",
          publisher: item.publisher || "Ukjent kilde",
          publishedAt: item.providerPublishTime || item.pubDate || 0,
          timeAgo: timeAgo(item.providerPublishTime || item.pubDate || 0),
          thumbnail: item.thumbnail?.resolutions?.[0]?.url || null
        }));
        newsCache.set(symbol, { items: mapped, fetchedAt: now });
        mapped.forEach(item => allNews.push({ ...item, symbol }));
      } catch (err) {
        errors.push({ symbol, error: err.message });
      }
    })
  );

  // Sorter etter tid (nyest først)
  allNews.sort((a, b) => b.publishedAt - a.publishedAt);

  // Begrens til 30 nyheter totalt
  const limited = allNews.slice(0, 30);

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ news: limited, errors, fetchedAt: now });
}
