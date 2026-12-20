const crypto = require("node:crypto");

const COOKIE_PATH = "/api";
const SESSION_COOKIE = "epic_session";
const FLOW_COOKIE = "epic_device_flow";

function clientCredentials() {
  const clientId = process.env.EPIC_OAUTH_CLIENT_ID;
  const clientSecret = process.env.EPIC_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

function cookieSecret() {
  return process.env.EPIC_OAUTH_CLIENT_SECRET || "";
}

function encodeSigned(value) {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  const signature = crypto.createHmac("sha256", cookieSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function decodeSigned(value) {
  if (!cookieSecret() || typeof value !== "string") return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = crypto.createHmac("sha256", cookieSecret()).update(payload).digest();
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

function getEpicSession(req) {
  const session = getSignedCookie(req, SESSION_COOKIE);
  if (!session || typeof session.accessToken !== "string" ||
      typeof session.accountId !== "string" || session.expiresAt <= Date.now()) return null;
  return session;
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

module.exports = {
  FLOW_COOKIE,
  SESSION_COOKIE,
  clearCookie,
  clientCredentials,
  encodeSigned,
  getAppAccessToken,
  getEpicSession,
  getSignedCookie,
  setCookie
};
