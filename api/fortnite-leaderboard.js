const accountId = process.env.EPIC_DEVICE_AUTH_ACCOUNT_ID;
const deviceId = process.env.EPIC_DEVICE_AUTH_DEVICE_ID;
const deviceSecret = process.env.EPIC_DEVICE_AUTH_SECRET;
const clientId = process.env.EPIC_OAUTH_CLIENT_ID;
const clientSecret = process.env.EPIC_OAUTH_CLIENT_SECRET;
let tokenCache = null;

async function getAccessToken() {
  if (!accountId || !deviceId || !deviceSecret || !clientId || !clientSecret) return null;
  if (tokenCache && tokenCache.expiresAt > Date.now() + 30000) return tokenCache.token;
  const body = new URLSearchParams({
    grant_type: "device_auth",
    account_id: accountId,
    device_id: deviceId,
    secret: deviceSecret,
    token_type: "eg1"
  });
  const upstream = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64")
    },
    body
  });
  if (!upstream.ok) return null;
  const payload = await upstream.json();
  const expiresIn = Number(payload.expires_in);
  if (!payload.access_token || !Number.isFinite(expiresIn)) return null;
  tokenCache = { token: payload.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  return payload.access_token;
}

function safeId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(value) ? value : null;
}

function statValue(entry, patterns) {
  const history = Array.isArray(entry.sessionHistory) ? entry.sessionHistory : [];
  let total = 0;
  let found = false;
  for (const session of history) {
    for (const [key, value] of Object.entries(session.trackedStats || {})) {
      if (patterns.some(pattern => pattern.test(key))) {
        const number = Number(value);
        if (Number.isFinite(number)) { total += number; found = true; }
      }
    }
  }
  return found ? total : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  const eventId = safeId(req.query.eventId);
  const windowId = safeId(req.query.windowId);
  const page = Number(req.query.page ?? 0);
  if (!eventId || !windowId) return res.status(400).json({ error: "invalid_tournament" });
  if (!Number.isInteger(page) || page < 0 || page > 99) return res.status(400).json({ error: "invalid_page" });
  if (!accountId || !deviceId || !deviceSecret || !clientId || !clientSecret) return res.status(503).json({ error: "epic_auth_not_configured" });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const token = await getAccessToken();
    if (!token) return res.status(502).json({ error: "epic_auth_failed" });
    const url = new URL(`https://events-public-service-live.ol.epicgames.com/api/v1/leaderboards/Fortnite/${encodeURIComponent(eventId)}/${encodeURIComponent(windowId)}/${encodeURIComponent(accountId)}`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("rank", "0");
    url.searchParams.set("appId", "Fortnite");
    url.searchParams.set("showLiveSessions", "true");
    const upstream = await fetch(url, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    if (upstream.status === 429) {
      const retryAfter = upstream.headers.get("retry-after");
      if (retryAfter) res.setHeader("Retry-After", retryAfter);
      return res.status(429).json({ error: "epic_rate_limited" });
    }
    if (!upstream.ok) {
      return res.status(502).json({ error: "leaderboard_request_failed" });
    }
    const payload = await upstream.json();
    const entries = (Array.isArray(payload.entries) ? payload.entries : []).map(entry => {
      const kills = statValue(entry, [/kill/i, /eliminat/i]);
      const matches = statValue(entry, [/matches/i, /sessions/i]) ?? (Array.isArray(entry.sessionHistory) ? entry.sessionHistory.length : null);
      const wins = statValue(entry, [/victory/i, /wins/i, /placement.*0/i]);
      return {
        rank: entry.rank,
        points: entry.pointsEarned,
        kills,
        matches,
        wins,
        teamAccountIds: Array.isArray(entry.teamAccountIds) ? entry.teamAccountIds : []
      };
    });
    const accountIds = [...new Set(entries.flatMap(entry => entry.teamAccountIds).filter(Boolean))].slice(0, 100);
    const names = new Map();
    if (accountIds.length) {
      const accountUrl = new URL("https://account-public-service-prod.ol.epicgames.com/account/api/public/account");
      accountIds.forEach(id => accountUrl.searchParams.append("accountId", id));
      const accountsResponse = await fetch(accountUrl, {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
        signal: controller.signal
      });
      if (accountsResponse.ok) {
        const accounts = await accountsResponse.json();
        if (Array.isArray(accounts)) {
          accounts.forEach(account => { if (account.id) names.set(account.id, account.displayName || account.id); });
        }
      }
    }
    entries.forEach(entry => {
      entry.teamName = entry.teamAccountIds.map(id => names.get(id) || id).join(" · ");
    });
    res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json({
      eventId,
      windowId,
      page,
      totalPages: payload.totalPages,
      updatedTime: payload.updatedTime,
      entries,
      fetchedAt: new Date().toISOString()
    });
  } catch (error) {
    return res.status(502).json({ error: "leaderboard_unreachable" });
  } finally {
    clearTimeout(timeout);
  }
};
