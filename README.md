# DEATHADDER (web)

Metallica-themed canvas-snake game. Hand-rolled JS port of `games/snake_pygame.py`.
Single static page, no build step, no third-party scripts.

## Layout

```
web2/
├── index.html        shell: canvas, overlays, splash, scorebar, touch controls
├── game.js           game engine — see file header for architecture
├── serve.py          tiny no-cache http.server (DEV ONLY — prod uses nginx)
├── music_meta.json   precomputed song sections + cymbal timestamps
├── mop.ogg           Master of Puppets (gameplay loop)
├── fwtbt.ogg         For Whom the Bell Tolls (game-over)
└── sprites/          119 PNG atlases dumped from the desktop pygame
                      (see /tmp/dump_sprites.py — re-run to refresh)
```

## Deploy targets

| Env  | Host                        | Server | URL                                                  |
|------|-----------------------------|--------|------------------------------------------------------|
| dev  | doubledealer (192.168.0.148)| python `serve.py` on `:8770` | http://192.168.0.148:8770/   |
| prod | space-bridge (192.168.0.189)| **nginx** on `:8770` (LAN-only) | http://192.168.0.189:8770/ |
| public | cloudflared named tunnel  | →   prod | https://snake.notermsandconditions.com/             |

## Push from dev → prod

```bash
PASS=$(bash /home/user1/clawd/skills/floppy-vault/scripts/floppy-read.sh system.primary_password)
sshpass -p "$PASS" rsync -az --delete --exclude='__pycache__' --exclude='*.pyc' \
  /home/user1/sandbox/midi-player/web2/ bad@192.168.0.189:/home/bad/deathadder/
sshpass -p "$PASS" ssh bad@192.168.0.189 \
  "echo '$PASS' | sudo -S -v && sudo rsync -a --delete /home/bad/deathadder/ /var/www/deathadder/ \
   && sudo chown -R www-data:www-data /var/www/deathadder"
unset PASS
```

After editing `game.js`, bump the cache-bust query string in `index.html`
(`?cb=N` → `?cb=N+1`) so iOS Safari actually refetches.

## Prod hardening (already in place)

nginx vhost at `/etc/nginx/sites-available/deathadder` on space-bridge:
- LAN-only listen (`192.168.0.189:8770`); cloudflared tunnel reaches it from CF
- security headers via `snippets/da-headers.conf` (CSP self-only, XFO DENY,
  XCTO nosniff, Referrer-Policy, Permissions-Policy)
- GET/HEAD only, dotfiles denied, `client_max_body_size 16k`, `limit_conn 64`
- gzip on; HTML never cached; png/ogg cache 1h

## Persistence

Per-browser via `localStorage`:
- `deathadder_top3` — `[{initials, score}, ...]`, max 3 (primary)
- `deathadder_highscore` — single int, legacy mirror

No server-side state. Clearing browser storage wipes the board.

## Difficulty

| Mode    | Wall hit       | Controls       |
|---------|----------------|----------------|
| 🟢 EASY  | tail loss      | AI demo plays  |
| 🟠 MEDIUM| tail loss      | you play       |
| 🔴 HARD  | instant death  | you play       |

Only player (non-demo) runs qualify for the leaderboard.

## Dev bots

`bots/` contains four playwright-driven smoke tests:

| Bot | What it checks | Pass criterion |
|-----|----------------|----------------|
| `survive.js` | 5 AI seeds run with `debugSkipToEnd(5)`, must reach LEVEL 2 splash | 5/5 reach `levelEndDone` |
| `visual.js`  | Screenshot 3 early frames (seed=1337), pixelmatch vs baseline | <2% pixels differ |
| `perf.js`    | Sample RAF intervals for 8s | p50 ≤ 22ms, p95 ≤ 40ms |
| `fuzz.js`    | Random keyboard input for 12s | no pageerrors, game state intact |

Run individually (`node bots/survive.js`) or `bots/run-all.sh`. Pass `--strict` to make the runner exit non-zero on any failure. Baseline visual frames: `UPDATE_BASELINE=1 node bots/visual.js`.

All bots load the dev URL with `?dev=1`, which exposes `window.__game` so they can introspect/poke live state via `page.evaluate`.

## Dev-only level-1 skip

- `]` key — jumps to 5 seconds before song end (fires the level-end transition without sitting through 8 min of Master of Puppets).
- `?dev=1` URL — adds a `SKIP TO END` button top-right (mirrors `]`).
- Also exposes `window.__game` for the bots.

## End-of-level mechanic

At `songLen + 1s` (set in `LEVEL_END_TRIGGER_S`), a thick black wall with a red glowing edge slides in from the right at `LEVEL_END_WALL_PPS` px/s. The snake is absorbed (no skill check), music fades over `LEVEL_END_FADE_S`. Once the wall covers the screen + `LEVEL_END_HOLD_S` hold, the splash overlay swaps to "L E V E L 2 — COMING SOON — TAP TO REPLAY LEVEL 1". Tapping restarts level 1. Level 2 itself isn't built yet.

## Refreshing sprites

If you edit `games/snake_pygame.py` graphics, re-export PNGs:

```bash
python3 /tmp/dump_sprites.py        # writes web2/sprites/*.png
```

(Script calls each `make_*` function in the desktop game and saves the surface.)
