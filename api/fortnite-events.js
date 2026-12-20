const regions = new Set(["EU", "NAC", "NAW", "BR", "ME", "ASIA", "OCE"]);
const sourceUrl = "https://fortnitecontent-website-prod07.ol.epicgames.com/content/api/pages/fortnite-game";
const { getGlobalEpicSession } = require("../lib/epic-auth");

async function getEpicEventData(region) {
  const session = await getGlobalEpicSession();
  if (!session) return null;
  const url = new URL(`https://events-public-service-live.ol.epicgames.com/api/v1/events/Fortnite/data/${encodeURIComponent(session.accountId)}`);
  url.searchParams.set("region", region);
  url.searchParams.set("showPastEvents", "false");
  const upstream = await fetch(url, {
    headers: { Accept: "application/json", Authorization: `Bearer ${session.accessToken}` }
  });
  if (!upstream.ok) return null;
  const payload = await upstream.json();
  if (!payload || !Array.isArray(payload.events)) return null;
  return payload;
}

function humanizeEventId(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b[a-z]/g, letter => letter.toUpperCase())
    .trim();
}

function readableEventName(value) {
  if (typeof value !== "string") return "";
  const name = value.trim();
  if (!name) return "";
  if (/^[a-z][_-]?\d+$/i.test(name)) return "";
  if (/^epicgames_/i.test(name)) return "";
  if (/^(event|tournament|template)[_-]/i.test(name) && !/\b(cup|tournament|arena|cash|division|ranked)\b/i.test(name)) return "";
  return name;
}

function cleanEpicTitle(value, region) {
  if (typeof value !== "string") return "";
  const cleaned = value.trim()
    .replace(/^Epicgames?\s+/i, "")
    .replace(/^Fortnite\s+/i, "")
    .replace(/\bS\d{1,3}\b\s*/gi, "")
    .replace(/\bPRCup\b/gi, "PR Cup")
    .replace(/\bCashCup\b/gi, "Cash Cup")
    .replace(/\bWorkshopCup\b/gi, "Workshop Cup")
    .replace(/\bBattleRoyale\b/gi, "Battle Royale")
    .replace(/\bZeroBuild\b/gi, "Zero Build")
    .replace(/\s+/g, " ")
    .trim();
  if (region) {
    return cleaned
      .replace(new RegExp(`\\s+${region}\\s*$`, "i"), "")
      .replace(/\s+/g, " ")
      .trim();
  }
  return cleaned;
}

function eventTitle(event, templates, templateIds, region) {
  const template = templateIds.map(id => templates.get(id)).find(Boolean);
  const metadata = event?.metadata || {};
  const templateMetadata = template?.metadata || template || {};
  const candidates = [
    metadata.longName,
    metadata.shortName,
    metadata.eventName,
    metadata.tournamentName,
    metadata.title,
    metadata.displayName,
    metadata.name,
    metadata.webId,
    templateMetadata.longName,
    templateMetadata.shortName,
    templateMetadata.eventName,
    templateMetadata.tournamentName,
    templateMetadata.title,
    templateMetadata.displayName,
    templateMetadata.name,
    templateMetadata.webId
  ];
  const title = candidates.map(value => cleanEpicTitle(value, region)).find(Boolean);
  if (title) return title;
  const eventIdName = readableEventName(event?.eventId) || readableEventName(humanizeEventId(event?.eventId));
  return eventIdName || "Fortnite Competitive Cup";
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
              isTBD: Boolean(window.isTBD) || !window.beginTime || !window.endTime,
              round: window.round,
              playlistId: template?.playlistId || null
            };
          }).sort((a, b) => (Date.parse(a.beginTime) || Number.MAX_SAFE_INTEGER) - (Date.parse(b.beginTime) || Number.MAX_SAFE_INTEGER));
          const templateIds = event.eventWindows.map(window => window.eventTemplateId).filter(Boolean);
          const title = eventTitle(event, templates, templateIds, region);
          const subtitle = [
            event.metadata?.tournamentType,
            event.metadata?.roundType,
            event.metadata?.eventType
          ].map(value => cleanEpicTitle(value, region)).find(Boolean);
          return {
            eventId: event.eventId,
            name_line1: title,
            name_line2: subtitle || "",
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
