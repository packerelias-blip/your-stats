const {
  FLOW_COOKIE,
  SESSION_COOKIE,
  clearCookie,
  clientCredentials,
  encodeSigned,
  getSignedCookie,
  setCookie
} = require("../lib/epic-auth");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (!clientCredentials()) return res.status(503).json({ error: "epic_client_not_configured" });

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
    if (!token.access_token || !token.account_id || !Number.isFinite(expiresIn)) {
      clearCookie(res, FLOW_COOKIE);
      return res.status(502).json({ error: "epic_auth_invalid_token" });
    }
    const expiresAt = Date.now() + expiresIn * 1000;
    setCookie(res, SESSION_COOKIE, encodeSigned({
      accessToken: token.access_token,
      accountId: token.account_id,
      expiresAt
    }), Math.max(1, Math.floor(expiresIn)));
    clearCookie(res, FLOW_COOKIE);
    return res.status(200).json({ status: "authorized", expiresAt: new Date(expiresAt).toISOString() });
  } catch (error) {
    console.error("Epic device login polling failed:", error.name || "unknown error");
    return res.status(502).json({ error: "epic_auth_unavailable" });
  }
};
