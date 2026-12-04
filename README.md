# CFB Playoff Pick Pool

A small web app for a college football playoff confidence pool.

Each round, players pick **against the spread** and the **over/under** for every game, then rank all of those picks by confidence.
With 4 games there are 8 picks, so the most confident pick is worth 8, the next 7, and so on down to 1.
Win a pick and you score its confidence value. A push scores 0.

## Pages

| Page | URL | Who |
| --- | --- | --- |
| Leaderboard | `/` | Everyone. Season standings plus every player's picks once a round is locked. |
| Make Picks | `/picks` | Everyone. Enter your name and a PIN, make picks, and resubmit as often as you like until the round locks. |
| Commissioner | `/admin` | You. Password protected. |

## Commissioner workflow

1. Go to `/admin` and log in with `ADMIN_PASSWORD`.
2. Create a round (e.g. "First Round") and add its games: Team A, Team A's spread (`-6.5` = Team A favored by 6.5), Team B, over/under.
3. Share the link. While the round is **open**, picks are hidden from everyone.
4. At kickoff, click **Lock picks**. Picks freeze and appear on the leaderboard.
5. As games finish, enter the final scores and click **Save**. Covers and over/unders are worked out and the leaderboard updates.

You can also delete someone's entry (say a player forgot their PIN, or someone submitted as a friend).

## Running it

Needs Node 18 or newer. No dependencies to install.

```sh
ADMIN_PASSWORD=pick-a-good-one npm start
# open http://localhost:3000
```

Environment variables:

- `ADMIN_PASSWORD`: commissioner password (default `changeme`; set your own)
- `PORT`: port to listen on (default `3000`)
- `DATA_DIR`: where `db.json` is stored (default `./data`)

## Hosting

All data lives in one file, `DATA_DIR/db.json`, so the host needs a **persistent disk**.
Free tiers that wipe the disk on restart (such as Render's free web services) will lose the picks.
Options that work:

- **Railway**: deploy from this GitHub repo, add a volume mounted at `/data`, and set `DATA_DIR=/data` and `ADMIN_PASSWORD`.
- **Fly.io**: `fly launch`, then `fly volumes create data` and mount it at `/data`; set the same two variables.
- **Render** (paid instance): add a disk at `/data` and set the same two variables.
- Any small VPS or a home computer: `npm start` behind a tunnel or reverse proxy.

Back up `db.json` now and then, by copying it off the volume.
