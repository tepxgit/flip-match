# Plan: Memory Match Prize Game

## How the game works
- **The host sets up the board:** total number of cards, the prizes and their amounts, and how many **Bokya** cards to include.
- **Minor prizes** are pairs. Two matching cards (₱50 + ₱50, for example) win that prize.
- **Jackpots** are sets of 3. A player has to find all 3 cards of the same jackpot to win it. There can be several jackpots, each with its own amount (for example ₱1,000 × 1 and ₱500 × 2).
- **Bokya** are the cards to avoid (*iwasan*). Any Bokya matches any other Bokya. Flipping two Bokya eliminates the player with no prize.
- **Players line up and take turns.** On a match the player is finished: they type their name, and the win is recorded so they can be paid later. On a miss the cards flip back face-down and the next person goes. Everyone in line can watch and remember where cards are.

## Setup screen (host)
| Input | Example |
|---|---|
| Minor prizes (amount + number of pairs, one row each) | ₱20 × 5 pairs, ₱50 × 3 pairs, ₱100 × 1 pair |
| Jackpots (amount + how many, one row each, 3 cards per jackpot) | ₱1,000 × 1, ₱500 × 2 |
| Bokya count | 6 |
| Blank/filler cards (optional) | auto |
| **Total cards** | worked out from the rows above, or typed in with filler cards added to reach it |

Setup is checked before the game starts. For example, the prize pairs plus 3 cards per jackpot plus the Bokya can't add up to more than the total. The cards are shuffled with a fair random shuffle (`crypto.getRandomValues`).

## Game screen
- A grid of face-down cards that resizes to fit a phone or tablet in portrait or landscape.
- A **turn panel** shows "Player #12" and which cards have been flipped this turn.
- Each card plays a flip animation and shows its value. Bokya gets its own design.
- What happens on each outcome:
  - **Prize pair:** a winner popup asks for the name. The prize is saved and those cards stay face-up (or are removed).
  - **Jackpot:** a celebration screen, then the name entry.
  - **Bokya pair:** an "Eliminated" screen. The cards flip back, or are removed if you want that.
  - **No match:** a short pause, the cards flip back, and the next player is up.
- An **Undo last turn** button for mis-taps, protected by a host PIN.

## Winners / payout screen
- A list of name, prize, amount and time, plus the total owed.
- A **Paid ✓** checkbox on each winner.
- **Export as CSV** and a share button, so you have a record outside the browser.

## Tech and hosting
- **Static only, no backend.** Everything runs on the one host device that people line up at.
- **Saved automatically on the device**, so a page refresh or a dead battery doesn't wipe the board or the winners list.
- **PWA:** it can be added to the home screen and works offline, which helps at events with poor signal.
- **Files:** `index.html`, `style.css`, `app.js`, `manifest.json`, `sw.js`. No build step.
- **Free hosting:** GitHub Pages, Netlify or Cloudflare Pages. You get a link you can open on any phone or tablet.
- **Optional later:** a backend (Supabase free tier) if several devices need to share one winners list.

## Build order
1. Setup form and checks, then generating and shuffling the deck.
2. The board, card flipping and turn logic (pair, triple, Bokya).
3. Winner name entry and the payout list with Paid checkbox and CSV export.
4. Saving to the device, host PIN, undo and reset.
5. PWA files, then testing on a phone and a tablet.
6. Deploying to GitHub Pages or Netlify.

## Open questions
1. **How many cards does one player flip per turn?** Suggestion: 2 cards. If both are jackpot cards, they get a third flip to try for the jackpot. Or should every turn be 3 flips?
2. **What does one jackpot card plus one other card count as?** Assumed: a plain miss. Two cards from *different* jackpots (₱1,000 + ₱500) are also a miss.
3. **What happens to a matched pair after someone wins it?** It can stay face-up so it's out of play, or the board can reshuffle for the next player.
4. **Bokya pairs:** do they stay on the board after eliminating someone, or are they removed?
5. **What about one Bokya plus a prize card?** Assumed: a plain miss.
6. **Filler cards:** should there be blank "try again" cards, or is every card either a prize, jackpot or Bokya?
7. **Who taps the cards?** The host on one tablet, or each player taps for themselves?
8. **Currency:** ₱?
