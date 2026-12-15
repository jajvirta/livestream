# Livestream scoreboard

A pool (9-ball / 10-ball) scoreboard overlay for PRISM Live Studio and a control page that several
scorekeepers can use at once. Static pages on S3 behind the existing CloudFront
distribution, plus a small Lambda + DynamoDB API. Same tooling as `darts-count`
and `paivan-ruoka`; no CloudFormation or CDK. Background: `context.txt`.

| Page | Use |
|---|---|
| `/live/overlay.html` | PRISM Web widget. Transparent, read-only, needs no key. Its height sets the size and its width only adds room, e.g. 1800 × 350. |
| `/live/control.html#key=API_TOKEN` | Open once per scorekeeper device; the key is then remembered. |

For parallel matches, add `?match=some-id` to both pages (default `main`;
lowercase letters, digits and hyphens), before the `#key=` part.

Using the default match every time means the overlay URL in PRISM never changes:
press **Next player match** between the individual matches (the team score is
kept) and **New team match** when a new team match starts. The team row is
hidden when neither player has a team name.

## Local development

    npm test
    npm run dev                 # http://localhost:3400/live/  key: dev
    HOST=0.0.0.0 npm run dev    # also reachable from phones on the same Wi-Fi

## Deploy

Copy `deploy.env.example` to `deploy.env` and fill it in, then:

    aws-vault exec <profile> -- ./bootstrap.sh       # once: bucket + /live/*
    aws-vault exec <profile> -- ./infra/backend.sh   # once, and after Lambda changes
    aws-vault exec <profile> -- ./deploy.sh          # every page change

The first two ask before changing the distribution. Run them one at a time.

## How it behaves

- Scorekeepers send "player 1 +1", applied with an atomic DynamoDB `ADD`, so
  simultaneous taps all count. Two people entering the *same* rack count it twice.
- The overlay polls every second through a 1 s CloudFront cache, so expect about
  1-2 s of delay. That is normally less than the video delay, so the score may
  change before viewers see the play.
- If the network drops, the overlay keeps the last score. The control page says
  when a tap could not be confirmed and never resends it by itself.
- After an API error CloudFront may repeat that error for up to ~10 s (its
  default error caching).
- Anyone with the key can change the score. To rotate it, change `API_TOKEN` in
  `deploy.env` and re-run `infra/backend.sh`.

A future external score feed can be a scheduled Lambda writing to the same item.
