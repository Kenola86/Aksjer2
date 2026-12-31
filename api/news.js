// Vercel Serverless Function: api/news.js
// Henter nyheter fra Euronext RSS + Google News fallback
// 🆕 Filtrerer bort nyheter eldre enn 7 dager

const CACHE_TTL_MS = 30 * 60 * 1000;
const newsCache = new Map();
const MAX_AGE_DAYS = 7; // 🆕 Kun nyheter fra siste 7 dager

function parseRSS(xml) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null) {
    const itemXml = match[1];
    const title = (itemXml.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>/) || 
                   itemXml.match(/<title>(.*?)<\/title>/) || [])[1] || "";
    const link = (itemXml.match(/<link>(.*?)<\/link>/) || [])[1] || "";
    const pubDate = (itemXml.match(/<pubDate>(.*?)<\/pubDate>/) || [])[1] || "";
    const description = (itemXml.match(/<description><!\[CDATA\[(.*?)\]\]><\/description>/) || 
                         itemXml.match(/<description>(.*?)<\/description>/) || [])[1] || "";
    if (title && link) {
      items.push({ title: title.trim(), link: link.trim(), pubDate: pubDate.trim(), description: description.trim() });
    }
  }
  return items;
}

function timeAgo(dateStr) {
  if (!dateStr) return "ukjent tid";
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return "akkurat nå";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min siden`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} timer siden`;
  return `${Math.floor(seconds / 86400)} dager siden`;
}

// 🆕 Sjekk om nyheten er innenfor 7-dagers vinduet
function isWithinMaxAge(pubDate) {
  if (!pubDate) return false;
  const date = new Date(pubDate);
  if (isNaN(date.getTime())) return false;
  const maxAge = Date.now() - (MAX_AGE_DAYS * 24 * 60 * 60 * 1000);
  return date.getTime() >= maxAge;
}

async function fetchEuronextNews(symbol) {
  try {
    const ticker = symbol.replace(/\.OL$/i, "");
    const url = `https://live.euronext.com/en/company-news-rss/${ticker}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.0)" },
      next: { revalidate: 1800 }
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = parseRSS(xml);
    // 🆕 Filtrer på pubDate + maks 7 dager
    return items
      .filter(item => isWithinMaxAge(item.pubDate))
      .slice(0, 5)
      .map(item => ({
        title: item.title,
        link: item.link,
        publisher: "Euronext",
        publishedAt: new Date(item.pubDate).getTime() || 0,
        timeAgo: timeAgo(item.pubDate),
        thumbnail: null,
        symbol: symbol
      }));
  } catch (err) {
    console.warn(`[Euronext] Feil for ${symbol}:`, err.message);
    return [];
  }
}

async function fetchGoogleNews(symbol) {
  try {
    const ticker = symbol.replace(/\.OL$/i, "");
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(ticker + " aksje")}&hl=no&gl=NO&ceid=NO:no`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; Aksjeoversikt/2.0)" },
      next: { revalidate: 1800 }
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = parseRSS(xml);
    // 🆕 Filtrer på pubDate + maks 7 dager
    return items
      .filter(item => isWithinMaxAge(item.pubDate))
      .slice(0, 3)
      .map(item => ({
        title: item.title,
        link: item.link,
        publisher: "Google News",
        publishedAt: new Date(item.pubDate).getTime() || 0,
        timeAgo: timeAgo(item.pubDate),
        thumbnail: null,
        symbol: symbol
      }));
  } catch (err) {
    console.warn(`[Google News] Feil for ${symbol}:`, err.message);
    return [];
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
  const allNews = [];
  const errors = [];

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = newsCache.get(symbol);
      if (!forceRefresh && cached && now - cached.fetchedAt < CACHE_TTL_MS) {
        // 🆕 Filtrer også cachet data på alder
        const freshItems = cached.items.filter(item => {
          const age = now - item.publishedAt;
          return age <= MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
        });
        freshItems.forEach(item => allNews.push(item));
        return;
      }

      let items = await fetchEuronextNews(symbol);
      if (items.length === 0) {
        items = await fetchGoogleNews(symbol);
      }

      if (items.length > 0) {
        newsCache.set(symbol, { items, fetchedAt: now });
        items.forEach(item => allNews.push(item));
      } else {
        errors.push({ symbol, error: "Ingen nyheter funnet (innenfor 7 dager)" });
      }
    })
  );

  // 🆕 Dobbeltsjekk: filtrer alt som er eldre enn 7 dager
  const maxAgeMs = MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const freshNews = allNews.filter(item => (now - item.publishedAt) <= maxAgeMs);

  freshNews.sort((a, b) => b.publishedAt - a.publishedAt);
  const limited = freshNews.slice(0, 30);

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ 
    news: limited, 
    errors, 
    fetchedAt: now,
    maxAgeDays: MAX_AGE_DAYS // 🆕 Informer frontend om aldersgrense
  });
}
