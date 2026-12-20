# your-stats
Fortnite Stats, Leaderboards &amp; Tournament Tracker

## Tournament schedule

The Vercel deployment loads the tournament listings through
`/api/fortnite-events`. It uses Epic Games' public Fortnite tournament-content
page, so no third-party API key or browser-side secret is required.

## Epic sign-in and live leaderboards

Set `EPIC_OAUTH_CLIENT_ID` and `EPIC_OAUTH_CLIENT_SECRET` as server-side Vercel
environment variables. The schedule page starts Epic's device-code flow and
shows the user a sign-in link and code. Epic access tokens are kept in a signed,
HttpOnly, Secure cookie and are never returned to browser JavaScript.

Each visitor must sign in with Epic to view exact event windows and live
leaderboards. Tokens are short-lived; visitors sign in again after expiry. Never
put Epic client credentials or access tokens in `index.html`, commits, or chat.
