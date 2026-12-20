const {
  FLOW_COOKIE,
  clearCookie,
  clientCredentials,
  encodeSigned,
  getSiteAdmin,
  getSignedCookie,
  saveStoredCredentials,
  setCookie,
  serviceKey
} = require("../lib/epic-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!clientCredentials()) return res.status(503).json({ error: "epic_client_not_configured" });
  if (!serviceKey()) return res.status(503).json({ error: "epic_storage_not_configured" });
  if (!await getSiteAdmin(req)) return res.status(403).json({ error: "site_admin_required" });

  const flow = getSignedCookie(req, FLOW_COOKIE);
  if (!flow || typeof flow.deviceCode !== "string" || flow.expiresAt <= Date.now()) {
    clearCookie(res, FLOW_COOKIE);
    return res.status(410).json({ error: "epic_device_code_expired" });
  }

  const { clientId, clientSecret } = clientCredentials();
  try {
    const response = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64")
      },
      body: new URLSearchParams({
        grant_type: "device_code",
        device_code: flow.deviceCode,
        token_type: "eg1"
      })
    });

    const token = await response.json();
    if (!response.ok) {
      const code = String(token.errorCode || token.error || "");
      if (code.includes("authorization_pending")) {
        return res.status(202).json({ status: "pending", interval: flow.interval });
      }
      if (code.includes("slow_down")) {
        flow.interval = Math.min((Number(flow.interval) || 5) + 5, 30);
        setCookie(res, FLOW_COOKIE, encodeSigned(flow), Math.max(1, Math.floor((flow.expiresAt - Date.now()) / 1000)));
        return res.status(202).json({ status: "pending", interval: flow.interval });
      }
      clearCookie(res, FLOW_COOKIE);
      return res.status(410).json({ error: "epic_device_authorization_failed" });
    }

    const expiresIn = Number(token.expires_in);
    if (!token.access_token || !token.account_id || !token.refresh_token || !Number.isFinite(expiresIn)) {
      clearCookie(res, FLOW_COOKIE);
      return res.status(502).json({ error: "epic_auth_invalid_token" });
    }
    const expiresAt = Date.now() + expiresIn * 1000;
    try {
      await saveStoredCredentials(token.account_id, {
        accessToken: token.access_token,
        refreshToken: token.refresh_token
      }, expiresAt);
    } catch (error) {
      console.error("Epic token persistence failed:", error.message);
      clearCookie(res, FLOW_COOKIE);
      return res.status(503).json({ error: "epic_storage_unavailable" });
    }
    clearCookie(res, FLOW_COOKIE);
    return res.status(200).json({ status: "authorized" });
  } catch (error) {
    console.error("Epic device login polling failed:", error.name || "unknown error");
    return res.status(502).json({ error: "epic_auth_unavailable" });
  }
};
