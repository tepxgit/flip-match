# 🎄 Flip Match — Christmas Edition

Memory-match prize game for a line of players on one phone or tablet. Pure HTML/CSS/JS, no backend, works offline once loaded.

## Rules
- Every prize pair and jackpot set has its own picture (🎅, ⛄, 🦌…). Cards only match their own twins, even if the amount is the same.
- **Minor prize:** flip the 2 cards with the same picture → win it.
- **Jackpot:** flip 2 cards of the same jackpot set → get a 3rd flip. 3rd card also from that set → win it.
- **ASIM (😖, optional):** flip any 2 ASIM cards → win the amount. Eating the sour item happens in person; the app doesn't track it.
- **Bokya (🪨):** decoy cards that never win. Flipping them just wastes the turn (a Bokya pair is a normal miss).
  - Optional (setup checkbox): **Bokya stay face-up once picked**, even when not a pair.
- Anything else is a miss: cards stay up for 2 seconds, flip back, next player.
- Winners type their name (optional: turn off "Ask winners for their name" and wins are listed as "Player #5", already marked Paid); won cards stay face-up and out of play.
- Game ends when every prize and jackpot is won (or the host ends it).

## Card backs
- No numbers, numbers in order, or **scattered** numbers (random spots, but they stay on the same card all round). Set per round.

## Rounds
- **+ Add round** in setup copies the round on screen; change its prizes, jackpots, ASIM, Bokya, pictures, card backs and timers. Winner names, PIN and screen settings apply to all rounds.
- When a round's prizes are all won, the host taps **Start round 2** (PIN-protected if a PIN is set). The host menu can also skip to the next round.
- Player numbers restart each round. The winners list, CSV and round history show the round.

## Host
- **Setup:** prize rows (amount + pairs), jackpot rows (amount + how many), optional ASIM cards (amount + pairs), Bokya count, optional PIN.
- **☰ Host** button (PIN-protected): winners & payouts, undo last turn, peek at board, end game / new board.
- **Winners list:** edit names, tick **Paid**, export CSV. Kept across games until you clear it.
- Everything is saved on the device, so refreshing or closing the browser doesn't lose the game.

## Full screen
- ⛶ button in the game's top bar toggles full screen. Setup option "Go full screen when the game starts" (on by default).
- iPhone Safari doesn't allow web pages to go full screen: use Add to Home Screen instead (the installed app is already full screen, so the button is hidden there).

## Sound
- Background music (Jingle Bells and We Wish You a Merry Christmas, public domain) loops while the board is on screen. 🎵 turns it on/off.
- **Use my own music** (setup): pick an MP3/M4A from the device to loop instead of the carols. It stays in that browser's storage, is never uploaded, and works offline. Pick it once per device.
- Sound effects for flips, matches, misses, a sour "bleugh" for ASIM pairs, and a drumroll when a jackpot is one card away. 🔊 mutes everything.
- iPhone/iPad: turn off silent mode, or browser sound won't play. Sound starts after the first tap.

## Run locally
```
python3 -m http.server 8000
```
Open http://localhost:8000. To try it on a phone on the same Wi-Fi, open `http://<your-mac-ip>:8000`.

## Deploy free (pick one)
**Netlify Drop (easiest, no account setup with git):** go to https://app.netlify.com/drop and drag this whole folder onto the page. You get a link instantly.

**GitHub Pages:**
1. Create a new public repo on GitHub and push this folder to it.
2. Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / root → Save.
3. Your link: `https://<username>.github.io/<repo>/`.

**Cloudflare Pages:** Workers & Pages → Create → Pages → upload this folder.

## Install on phone/tablet
Open the link, then:
- **iPhone/iPad (Safari):** Share → *Add to Home Screen*.
- **Android (Chrome):** ⋮ menu → *Install app* / *Add to Home screen*.

It then opens full-screen and works without internet.

## Updating
After changing any file, bump `VERSION` in `sw.js` and `APP_VERSION` in `app.js` (same number). Open devices switch to the new version automatically; the number shows at the bottom of the setup screen.

> Note: the winners list lives only on that one device. Export the CSV regularly as a backup.
