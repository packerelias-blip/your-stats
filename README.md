# your-stats
Fortnite Stats, Leaderboards &amp; Tournament Tracker

## Tournament schedule

The Vercel deployment loads the tournament listings through
`/api/fortnite-events`. It uses Epic Games' public Fortnite tournament-content
page, so no third-party API key or browser-side secret is required.

## Live Epic leaderboards

For live tournament standings, add these server-side environment variables in
Vercel:

- `EPIC_DEVICE_AUTH_ACCOUNT_ID`
- `EPIC_DEVICE_AUTH_DEVICE_ID`
- `EPIC_DEVICE_AUTH_SECRET`
- `EPIC_OAUTH_CLIENT_ID`
- `EPIC_OAUTH_CLIENT_SECRET`

Do not expose these values in `index.html`, commits or browser logs. The
`/api/fortnite-leaderboard` route uses them only on the server and refreshes
Epic's leaderboard every 30 seconds while the schedule page is open.
