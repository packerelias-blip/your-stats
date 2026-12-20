# your-stats
Fortnite Stats, Leaderboards &amp; Tournament Tracker

## Tournament schedule

The Vercel deployment loads the tournament listings through
`/api/fortnite-events`. It uses Epic Games' public Fortnite tournament-content
page, so no third-party API key or browser-side secret is required.

## Epic sign-in and live leaderboards

Run `supabase/epic_service_auth.sql` in the Supabase SQL Editor. Add these
server-side Vercel environment variables:

- `EPIC_OAUTH_CLIENT_ID` and `EPIC_OAUTH_CLIENT_SECRET` for Epic's
  `fortniteNewSwitch` OAuth client
- `SUPABASE_SERVICE_ROLE_KEY`

Sign into YOUR STATS with the site-admin account, open the schedule page and
select **Connect Epic account**. Approve Epic's one-time sign-in code. The Epic
refresh token is encrypted before it is stored in the RLS-protected Supabase
table; visitors can then view public tournament windows and live leaderboards
without signing into Epic themselves. Access tokens are refreshed server-side.

Never put Epic credentials, Supabase service-role keys, or Epic tokens in
`index.html`, commits, or chat.
