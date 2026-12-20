const {
  SESSION_COOKIE,
  clearCookie,
  getEpicSession,
  setCookie
} = require("../lib/epic-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const session = getEpicSession(req);
    return res.status(200).json({
      authenticated: Boolean(session),
      expiresAt: session ? new Date(session.expiresAt).toISOString() : null
    });
  }

  if (req.method === "DELETE") {
    clearCookie(res, SESSION_COOKIE);
    return res.status(200).json({ authenticated: false });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const { clientCredentials, encodeSigned, FLOW_COOKIE, getAppAccessToken } = require("../lib/epic-auth");
  if (!clientCredentials()) return res.status(503).json({ error: "epic_client_not_configured" });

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
