# CFB Playoff Pick Pool

A small web app for a college football playoff confidence pool.

Each round, players pick **against the spread** and the **over/under** for every game, then rank all of those picks by confidence.
With 4 games there are 8 picks, so the most confident pick is worth 8, the next 7, and so on down to 1.
Win a pick and you score its confidence value. A push scores 0.

## Pages

| Page | URL | Who |
| --- | --- | --- |
| Leaderboard | `/` | Everyone. Season standings plus every player's picks once a round is locked. |
| Sign Up | `/signup` | Everyone, once per season. Enter your name and get a random 4-digit PIN. |
| Live | `/live` | Everyone. Score, quarter and clock for the current round's games, from NCAA.com via the open-source [ncaa-api](https://github.com/henrygd/ncaa-api). Fetched only when the page is opened or **Refresh scores** is tapped, and shared for 30 seconds. Doesn't affect scoring. |
| Make Picks | `/picks` | Everyone. Choose your name, enter your PIN, make picks, and resubmit as often as you like until the round locks. |
| Commissioner | `/admin` | You. Password protected. |

## Commissioner workflow

1. Go to `/admin` and log in with `ADMIN_PASSWORD`.
2. Create a round (e.g. "First Round") and add its games: Team A, Team A's spread (`-6.5` = Team A favored by 6.5), Team B, over/under.
3. Share the link and have everyone sign up at `/signup`. While the round is **open**, picks are hidden from everyone.
4. Set **Picks close automatically at** to the first kickoff (or click **Lock picks now** yourself). At that time the round locks, picks freeze and appear on the leaderboard. You can see everyone's picks on the commissioner page at any time.
5. As games finish, enter the final scores and click **Save**. Covers and over/unders are worked out and the leaderboard updates.

The **Players** section lists everyone who has signed up. Use **Reset PIN** when someone loses theirs (the new PIN is shown to you once; send it to them), **Close sign-ups** once your group is in so nobody new can join, or **Remove** to kick someone out along with their picks. You can also delete a single entry from a round.

**Reset pool** wipes all rounds and picks, either keeping players and their PINs or removing everyone. Type `RESET` to confirm. A backup (`db.backup-<time>.json`) is saved next to `db.json` first.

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

- **Railway**: deploy from this GitHub repo (branch `main`), set `ADMIN_PASSWORD`, attach a volume mounted at `/data`, and generate a domain.
  The app finds the volume on its own (via `RAILWAY_VOLUME_MOUNT_PATH`), so `DATA_DIR` isn't needed.
  On Railway it refuses to start without `ADMIN_PASSWORD`, and warns in the logs if no volume is attached.
- **Fly.io**: `fly launch`, then `fly volumes create data` and mount it at `/data`; set the same two variables.
- **Render** (paid instance): add a disk at `/data` and set the same two variables.
- Any small VPS or a home computer: `npm start` behind a tunnel or reverse proxy.

The commissioner page shows whether data is on a volume (green) or will be lost on the next deploy (red).
Use **Download backup** before updates and after each round is scored; **Restore from backup** puts a downloaded file back.
