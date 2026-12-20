const crypto = require("node:crypto");

const COOKIE_PATH = "/api";
const FLOW_COOKIE = "epic_device_flow";
const SUPABASE_URL = "https://tlbbclagtyjwceqyvhtg.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_4TfLb-2nruQyldRt1ryF0A_it36wyEP";

function clientCredentials() {
  const clientId = process.env.EPIC_OAUTH_CLIENT_ID;
  const clientSecret = process.env.EPIC_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

function serviceKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}

function encryptionKey() {
  if (!serviceKey()) return null;
  return crypto.createHash("sha256").update(`your-stats-epic-token:${serviceKey()}`).digest();
}

function encodeSigned(value) {
  const credentials = clientCredentials();
  if (!credentials) return null;
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  const signature = crypto.createHmac("sha256", credentials.clientSecret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function decodeSigned(value) {
  const credentials = clientCredentials();
  if (!credentials || typeof value !== "string") return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = crypto.createHmac("sha256", credentials.clientSecret).update(payload).digest();
  let actual;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function requestCookies(req) {
  const header = req.headers?.cookie || "";
  return Object.fromEntries(header.split(";").map(part => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    const key = part.slice(0, index).trim();
    try {
      return [key, decodeURIComponent(part.slice(index + 1).trim())];
    } catch {
      return [key, ""];
    }
  }).filter(([key]) => key));
}

function appendCookie(res, cookie) {
  const existing = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", existing ? [...(Array.isArray(existing) ? existing : [existing]), cookie] : cookie);
}

function setCookie(res, name, value, maxAge) {
  appendCookie(res, `${name}=${encodeURIComponent(value)}; Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
}

function clearCookie(res, name) {
  appendCookie(res, `${name}=; Path=${COOKIE_PATH}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
}

function getSignedCookie(req, name) {
  return decodeSigned(requestCookies(req)[name]);
}

function encrypt(value) {
  const key = encryptionKey();
  if (!key) throw new Error("Supabase service key is not configured");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("base64url")).join(".");
}

function decrypt(value) {
  const key = encryptionKey();
  if (!key || typeof value !== "string") return null;
  const [ivValue, tagValue, encryptedValue] = value.split(".");
  if (!ivValue || !tagValue || !encryptedValue) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivValue, "base64url"));
    decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
    const result = Buffer.concat([
      decipher.update(Buffer.from(encryptedValue, "base64url")),
      decipher.final()
    ]).toString("utf8");
    return JSON.parse(result);
  } catch {
    return null;
  }
}

async function supabaseRequest(path, options = {}) {
  const key = serviceKey();
  if (!key) throw new Error("Supabase service key is not configured");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  if (!response.ok) throw new Error(`Supabase token storage returned HTTP ${response.status}`);
  if (response.status === 204 || String(options.headers?.Prefer || "").includes("return=minimal")) return null;
  return response.json();
}

async function getSiteAdmin(req) {
  const authorization = req.headers?.authorization || "";
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(authorization);
  if (!match) return false;
  const token = match[1];
  try {
    const userResponse = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
    });
    if (!userResponse.ok) return false;
    const adminResponse = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_site_admin`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: "{}"
    });
    if (!adminResponse.ok) return false;
    return (await adminResponse.json()) === true;
  } catch {
    return false;
  }
}

async function getAppAccessToken() {
  const credentials = clientCredentials();
  if (!credentials) return null;
  const body = new URLSearchParams({ grant_type: "client_credentials", token_type: "eg1" });
  const response = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString("base64")
    },
    body
  });
  if (!response.ok) return null;
  const token = await response.json();
  return typeof token.access_token === "string" ? token.access_token : null;
}

async function getStoredCredentials() {
  if (!serviceKey()) return null;
  const rows = await supabaseRequest("epic_service_auth?id=eq.true&select=id,account_id,credentials,access_expires_at,updated_at");
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function saveStoredCredentials(accountId, credentials, expiresAt) {
  await supabaseRequest("epic_service_auth?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      id: true,
      account_id: accountId,
      credentials: encrypt(credentials),
      access_expires_at: new Date(expiresAt).toISOString(),
      updated_at: new Date().toISOString()
    })
  });
}

async function getGlobalEpicSession() {
  if (!serviceKey()) return null;
  const row = await getStoredCredentials();
  if (!row) return null;
  let credentials = decrypt(row.credentials);
  if (!credentials?.refreshToken) return null;

  const currentExpiry = Date.parse(row.access_expires_at);
  if (credentials.accessToken && Number.isFinite(currentExpiry) && currentExpiry > Date.now() + 30000) {
    return { accountId: row.account_id, accessToken: credentials.accessToken };
  }

  const client = clientCredentials();
  if (!client) return null;
  const response = await fetch("https://account-public-service-prod.ol.epicgames.com/account/api/oauth/token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
      token_type: "eg1"
    })
  });
  if (!response.ok) {
    const latest = await getStoredCredentials();
    if (latest?.updated_at !== row.updated_at) {
      credentials = decrypt(latest?.credentials);
      if (credentials?.accessToken && Date.parse(latest.access_expires_at) > Date.now() + 30000) {
        return { accountId: latest.account_id, accessToken: credentials.accessToken };
      }
    }
    return null;
  }

  const token = await response.json();
  const expiresIn = Number(token.expires_in);
  if (!token.access_token || !Number.isFinite(expiresIn)) return null;
  credentials = {
    accessToken: token.access_token,
    refreshToken: token.refresh_token || credentials.refreshToken
  };
  await saveStoredCredentials(row.account_id, credentials, Date.now() + expiresIn * 1000);
  return { accountId: row.account_id, accessToken: credentials.accessToken };
}

async function clearStoredCredentials() {
  await supabaseRequest("epic_service_auth?id=eq.true", { method: "DELETE" });
}

module.exports = {
  FLOW_COOKIE,
  clearCookie,
  clearStoredCredentials,
  clientCredentials,
  encodeSigned,
  getAppAccessToken,
  getGlobalEpicSession,
  getSiteAdmin,
  getSignedCookie,
  getStoredCredentials,
  saveStoredCredentials,
  serviceKey,
  setCookie
};
