const regions = new Set(["EU", "NAC", "NAW", "BR", "ME", "ASIA", "OCE"]);
const sourceUrl = "https://fortnitecontent-website-prod07.ol.epicgames.com/content/api/pages/fortnite-game";
const epicAccountId = process.env.EPIC_DEVICE_AUTH_ACCOUNT_ID;
const epicDeviceId = process.env.EPIC_DEVICE_AUTH_DEVICE_ID;
const epicDeviceSecret = process.env.EPIC_DEVICE_AUTH_SECRET;
const epicClientId = process.env.EPIC_OAUTH_CLIENT_ID;
const epicClientSecret = process.env.EPIC_OAUTH_CLIENT_SECRET;
let epicTokenCache = null;

async function epicAccessToken() {
  if (!epicAccountId || !epicDeviceId || !epicDeviceSecret || !epicClientId || !epicClientSecret) return null;
  if (epicTokenCache && epicTokenCache.expiresAt > Date.now() + 30000) return epicTokenCache.token;

  const body = new URLSearchParams({
    grant_type: "device_auth",
    account_id: epicAccountId,
    device_id: epicDeviceId,
    secret: epicDeviceSecret,
    token_type: "eg1"
  });
  const upstream = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${epicClientId}:${epicClientSecret}`).toString("base64")
    },
    body
  });
  if (!upstream.ok) return null;
  const token = await upstream.json();
  const expiresIn = Number(token.expires_in);
  if (!token.access_token || !Number.isFinite(expiresIn)) return null;
  epicTokenCache = { token: token.access_token, expiresAt: Date.now() + expiresIn * 1000 };
  return token.access_token;
}

async function getEpicEventData(region) {
  const token = await epicAccessToken();
  if (!token) return null;
  const url = new URL(`https://events-public-service-live.ol.epicgames.com/api/v1/events/Fortnite/data/${encodeURIComponent(epicAccountId)}`);
  url.searchParams.set("region", region);
  url.searchParams.set("showPastEvents", "false");
  const upstream = await fetch(url, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` }
  });
  if (!upstream.ok) return null;
  const payload = await upstream.json();
  if (!payload || !Array.isArray(payload.events)) return null;
  return payload;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const region = typeof req.query.region === "string" ? req.query.region.toUpperCase() : "EU";
  if (!regions.has(region)) {
    return res.status(400).json({ error: "invalid_region" });
  }

  const url = new URL(sourceUrl);
  url.searchParams.set("lang", "en");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const epicData = await getEpicEventData(region);
    if (epicData) {
      const templates = new Map((epicData.templates || []).map(template => [template.eventTemplateId, template]));
      const events = (epicData.events || [])
        .filter(event => event && Array.isArray(event.eventWindows))
        .map(event => {
          const windows = event.eventWindows.map(window => {
            const template = templates.get(window.eventTemplateId);
            return {
              id: window.eventWindowId,
              beginTime: window.beginTime,
              endTime: window.endTime,
              isTBD: window.isTBD,
              round: window.round,
              playlistId: template?.playlistId || null
            };
          }).sort((a, b) => Date.parse(a.beginTime) - Date.parse(b.beginTime));
          const title = (event.metadata && event.metadata.webId) || event.eventId;
          return {
            eventId: event.eventId,
            name_line1: title,
            name_line2: event.metadata?.tournamentType || "",
            region,
            windows
          };
        })
        .filter(event => event.windows.length);

      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return res.status(200).json({
        events,
        fetchedAt: new Date().toISOString(),
        region,
        source: "Epic Games Events",
        leaderboardAvailable: true
      });
    }

    const upstream = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });

    if (upstream.status === 429) {
      const retryAfter = upstream.headers.get("retry-after");
      if (retryAfter) res.setHeader("Retry-After", retryAfter);
      return res.status(429).json({ error: "provider_rate_limited" });
    }
    if (!upstream.ok) {
      console.error("Epic tournament content returned HTTP", upstream.status);
      return res.status(502).json({ error: "provider_request_failed" });
    }

    let payload;
    try {
      payload = await upstream.json();
    } catch (error) {
      console.error("Epic tournament content returned invalid JSON");
      return res.status(502).json({ error: "provider_invalid_response" });
    }

    const section = payload?.tournamentinformation;
    const tournamentInfo = section?.tournament_info?.tournaments;
    if (!Array.isArray(tournamentInfo)) {
      return res.status(502).json({ error: "provider_invalid_response" });
    }

    const events = tournamentInfo
      .filter(tournament => tournament && typeof tournament === "object")
      .map(tournament => ({
        name_line1: tournament.long_format_title || tournament.title_line_1 || tournament.tournament_display_id || "Fortnite tournament",
        name_line2: tournament.title_line_2 || "",
        schedule: tournament.schedule_info || "",
        description: tournament.details_description || tournament.flavor_description || "",
        region,
        poster: tournament.square_poster_image || tournament.poster_front_image || "",
        tournamentId: tournament.tournament_display_id || ""
      }));

    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
    return res.status(200).json({
      events,
      fetchedAt: new Date().toISOString(),
      region,
      source: "Epic Games tournament content"
    });
  } catch (error) {
    console.error("Epic tournament content request failed:", error.name || "unknown error");
    return res.status(502).json({ error: "provider_unreachable" });
  } finally {
    clearTimeout(timeout);
  }
};
