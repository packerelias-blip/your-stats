const {
  clearStoredCredentials,
  clientCredentials,
  encodeSigned,
  FLOW_COOKIE,
  getAppAccessToken,
  getSiteAdmin,
  getStoredCredentials,
  serviceKey,
  setCookie
} = require("../lib/epic-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    try {
      if (!serviceKey()) return res.status(200).json({ configured: false, connected: false });
      const session = await getStoredCredentials();
      return res.status(200).json({ configured: true, connected: Boolean(session) });
    } catch (error) {
      console.error("Epic auth storage status failed:", error.message);
      return res.status(503).json({ configured: false, connected: false });
    }
  }

  if (req.method === "DELETE") {
    if (!await getSiteAdmin(req)) return res.status(403).json({ error: "site_admin_required" });
    try {
      await clearStoredCredentials();
      return res.status(200).json({ connected: false });
    } catch (error) {
      console.error("Epic auth disconnect failed:", error.message);
      return res.status(503).json({ error: "epic_storage_unavailable" });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  if (!clientCredentials()) return res.status(503).json({ error: "epic_client_not_configured" });
  if (!serviceKey()) return res.status(503).json({ error: "epic_storage_not_configured" });
  if (!await getSiteAdmin(req)) return res.status(403).json({ error: "site_admin_required" });

  try {
    await getStoredCredentials();
  } catch (error) {
    console.error("Epic auth storage is unavailable:", error.message);
    return res.status(503).json({ error: "epic_storage_unavailable" });
  }

  try {
    const appToken = await getAppAccessToken();
    if (!appToken) return res.status(502).json({ error: "epic_auth_unavailable" });
    const response = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/deviceAuthorization", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Bearer ${appToken}`
      },
      body: new URLSearchParams({ prompt: "login" })
    });
    if (!response.ok) return res.status(502).json({ error: "epic_device_login_unavailable" });
    const device = await response.json();
    if (!device.device_code || !device.user_code || !device.verification_uri) {
      return res.status(502).json({ error: "epic_device_login_invalid_response" });
    }
    const verificationUrl = new URL(device.verification_uri_complete || device.verification_uri);
    if (verificationUrl.protocol !== "https:" ||
        !["epicgames.com", "www.epicgames.com"].includes(verificationUrl.hostname)) {
      return res.status(502).json({ error: "epic_device_login_invalid_response" });
    }

    const lifetime = Math.max(60, Math.min(Number(device.expires_in) || 600, 1800));
    const interval = Math.max(5, Number(device.interval) || 5);
    setCookie(res, FLOW_COOKIE, encodeSigned({
      deviceCode: device.device_code,
      expiresAt: Date.now() + lifetime * 1000,
      interval
    }), lifetime);
    return res.status(200).json({
      verificationUri: verificationUrl.toString(),
      userCode: device.user_code,
      expiresIn: lifetime,
      interval
    });
  } catch (error) {
    console.error("Epic device login start failed:", error.name || "unknown error");
    return res.status(502).json({ error: "epic_auth_unavailable" });
  }
};
