# Redesign, wallet side: every inventory row and where it lives now

Source: `~/Desktop/longtail-audit/INVENTORY.md`, sections 1 to 7b and 9 (the Danger Zone, section 8, is the other
builder's). Status: **done** = kept (restyled or reworded), **moved** = kept in another place, **cut** = removed, with
the reason, for the lead to decide. Paths are under `src/web/`.

## 1.1 Header

| # | Element | Now | Status |
|---|---|---|---|
| 1 | Skip to content | `ui/Chrome.tsx` Header, first focusable | done |
| 2 | Seal "C" + "Chief of Staff" home button | the "chief / by bumpwise" lockup (`ui/kit.tsx` Lockup), a link, aria "Chief by Bumpwise, home"; signed in it goes to your wallet | done |
| 3 | "Powered by Coingecko API" in the header | footer only, once ("Powered by CoinGecko API", CoinGecko's logo, linked) | moved |
| 4 | Danger Zone link | header `a.dz-link` (amber dot) when signed in or on the mock samples; signed out in the footer and the home's Danger Zone card | done |
| 5 | Phone QR button + popover | Your account → "Open Chief on your phone"; Connect sheet on a desktop with no wallet; home "Connect on your phone" | moved |
| 6 | "Show the sources" switch | header, only with `?inside=1` (internals) | moved |
| 7 | Theme button | Your account → Appearance (Auto / Light / Dark), and the footer's Appearance for everyone (signed out too) | moved |

## 1.2 Footer

| Element | Now | Status |
|---|---|---|
| Powered by Coingecko API | footer, once | done |
| Built by Bumpwise Traders | footer link "Bumpwise Traders"; "Chief by Bumpwise" line | done |
| "Data by Coingecko API · Wallet data via Helius · Swaps quoted by Jupiter · Wording by Claude" | How Chief works → "Where the numbers come from" | moved |
| Small print on "our rule" | How Chief works → under "Where the numbers come from" | moved |
| (new) How Chief works, Danger Zone links | footer | new |
| Your limits (was at the foot of every page) | footer (`details.your-limits`), Your account sheet, How Chief works | done |

## 1.3 Account prompt bar

| Case | Now | Status |
|---|---|---|
| Wallet on another (shown) account, "Sign in as {x}", "Not now" | same three wordings and buttons, restyled as a slim cobalt banner (`App.tsx` AccountPrompt) | done |
| Switched to an unseen account, "Connect {wallet}" | same | done |
| Before signing, "Switch to {new}" | same | done |
| Sign-in error under the buttons | same | done |

## 1.4 Phone QR popover

| Element | Now | Status |
|---|---|---|
| Title, Phantom / Solflare tabs, QR, "too long" note, scan note + link | `ui/PhoneQR.tsx` block (segmented Phantom / Solflare, QR, note, "The link"), in Your account and the Connect sheet | moved |
| Escape / click outside closes | the sheet around it closes on Esc, the scrim, Back | done |

## 1.5 "Which wallet signs?" modal

| Element | Now | Status |
|---|---|---|
| Heading, one button per wallet, Cancel | `ui/Chrome.tsx` WhichWalletSheet: "Which wallet?", "Use {wallet}" buttons with icons; closing (×, Esc) = Cancel ("No wallet chosen.") | done |

## 1.6 Mock-mode banners

| Element | Now | Status |
|---|---|---|
| Wallet page "Sample data. Mock mode is on (?mock=1)…" + "Leave sample data" | same words (`ui/WalletView.tsx`, `.mock-banner`) | done |
| Danger Zone banner and chips | Danger Zone builder | n/a |

## 2. Home `/` (was the landing)

| Element | Now | Status |
|---|---|---|
| Kicker, H1, sub | `ui/Home.tsx`: "Your wallet's chief of staff", "Know what's happening in your wallet, and why.", plain sub (no agent internals) | done |
| Door 01 demo wallet | "See an example wallet →" under the look-up | done |
| Door 02 three samples | "More examples" fold with the three, same titles and blurbs | done |
| Door 03 paste + format check + limit note | "or look first": `#paste` + "Look", same error sentence, `LimitNote looks` | done |
| Door 04 wallets found: "Sign in with {wallet}" | first and biggest: "Connect {wallet}" (one per wallet, first is primary), "Check your wallet…" while waiting, "One signature to sign in. It costs nothing and can't move funds." | done |
| Door 04 no wallet: Open in Phantom / Solflare | phone: the two buttons; desktop: "Connect on your phone" (Connect sheet: the two links + the QR) | done |
| Door 04 sign-in failed | red line under the buttons, unchanged words | done |
| Door 04 signed in: "Open my wallet" | **cut**: signed in, home is your wallet (plan B) | cut |
| Door 04 signed in: "Not you? Sign out" | Your account sheet → Sign out | moved |
| "One loop, every hour" (Watch, Explain, Suggest, Remember) | home: three benefit cards (every 4 hours); How Chief works: the four steps | moved |
| Closing promise (signature, no fee, only signer, Bumpwise mood) | home trust line "You stay the only signer · No fees · Prices from CoinGecko"; How Chief works "What Chief can't do" | moved |
| Unknown path renders landing | home with "That page doesn't exist. Here's the start." (signed in: your wallet) | done |
| States: no wallet, paste error, wallet present, two wallets, signing in, sign-in failed, signed in, after sign out | all kept; signed in = your wallet | done |
| (new) phone-frame preview (plan A), labelled as an example with made-up numbers | home | new |
| (new) Danger Zone invitation card | home | new |

## 3.1 What opening a wallet page does

Unchanged (`live/ChiefProvider.tsx`): socket, peek for demo/sample/pasted, `seen` for own, "Agent unreachable" after 9 s. **done**

## 3.2 The wallet page, top to bottom

| Element | Now | Status |
|---|---|---|
| A. Mock banner | kept | done |
| B1. Kicker date · address · kind | `.brief-kicker`: "Your wallet · abcd…wxyz" (Solscan link); others "Example wallet / Example: tokenized stocks / Looked up · read-only · abcd…wxyz". The date is **cut** (the browser shows it; it said nothing) | done / cut |
| B2. H1 variants | the H1 is the total (`.holdings-total`, big); the status line `.brief-h`: "{SYM} just moved −8%. Chief is looking into it now.", "Chief is looking at this wallet now. About 25 seconds.", "Chief hasn't looked at this wallet yet.", "2 things need you", "Nothing needs you right now"; "I noticed {SYM} move…" → "· Woke on {SYM} −8% in 15 min" after "Updated …" | done |
| B3. Sub-line: N things need you, last checked, next in | status line + "Updated 6 min ago"; "next in 41 min" **cut** (plan B: noise; and the schedule is every 4 hours now) | done / cut |
| B3. "Press Run now under How I work…" | status "Chief hasn't looked at this wallet yet." with Check now beside it | done |
| B3. Asleep after a week | "Chief was resting while you were away; it looks again when you sign in and open this page." | done |
| B3. Hourly checks start later (new agents cap) | `.hourly-later`, reworded for every 4 hours and Check now | done |
| B3. "Chief's look from 2:14 PM" (others) | `.saved-look`, kept | done |
| B4. Watch pill: N tokens live, STREAMING/POLLING, last move | "● Watching 3 tokens live · last sharp move 5 h ago: …"; STREAMING/POLLING only with `?inside=1` | done |
| C. Offline panel, Try again, Back | restyled card, plain words, same buttons | done |
| D1. Holdings: total + today | the hero: total, "−$118.20 (−3.8%) today" (dollars added) | done |
| D1. "N priced holdings, N CoinGecko can't price · checked …" | "What you hold · N tokens"; footer "N tokens without a price"; "Updated …" in the hero | done |
| D1. Rows: symbol, amount, value, 24 h | logo (CoinGecko image or a coloured disc), symbol, amount in `small`, dollars, 24 h % | done |
| D1. Same-symbol short mint | kept | done |
| D1. Tags needs you / note / order | "Needs you" tag; a cobalt dot for a note, an amber dot for an alert | done |
| D1. "+12% vs buy" | in the Why answer: "You paid $0.56 on average · down 64.0% since" | moved |
| D1. Why? / Why it moved / Hide, asking, failed | kept on each row; failure reworded "Chief couldn't look right now (…). Nothing changed; try again later." | done |
| D1. Why block: verdict, also, Bumpwise note, What I checked | answer under the row; "What Chief checked" is a Details fold | done |
| D1. Trade / Close trade | "Trade" (`.h-trade-btn`, owners) opens the Trade sheet; closing is the sheet's × | done |
| D1. Show N more, small holdings line | kept, with dollars | done |
| D1. Why? limit note | under the list (`.limit-note[data-limit="why"]`) | done |
| D2. Brief label variants + since time | "Since you last looked" / "Over the last 24 hours" / "Your wallet today", time on the right | done |
| D2. Market box (dot, label, fear and greed, reason, Bumpwise link) | one line "Market: Neutral · reason · read by Bumpwise Traders"; the fear-and-greed number in its tooltip | done |
| D2. Brief bullets | at most three, no repeats, and not the bare "Your wallet is $X." (the hero shows it) | done |
| D2. "Written by Claude · every number…" | card Why? footers and How Chief works say how wording works | moved |
| D2. Empty states | "Chief is looking at this wallet now; this follows in a moment." / "This comes with Chief's first look…" / "Nothing else stands out." | done |
| D3. Needs you: label, empty text, cards, done of 48 h | "Needs you" + count; empty: the section is gone and the hero says "Nothing needs you right now" (first look: "Anything that needs a decision will land here…"); done cards stay under it (one-line done face) | done |
| D4. Notes on your holdings | "For your information" section (info cards) | done |
| D5. Your trading | Chief works for you → "Your trading habits" fold | moved |
| E1. Standing orders | Chief works for you → "Alerts" fold (list) + Add alert sheet (form) | moved |
| E2. What I've learned | Alerts fold → "What Chief remembers" (rules, why, days left, bar, Forget) | moved |
| F. Housekeeping fold, counter, reclaim cards | "Get SOL back" fold (counter in SOL and dollars, "Review and get it back") + Clean up sheet (quick action "Clean up +$x") with the counter and the cards | moved |
| F. How I work fold | **cut as a container**: check-ins → "Activity" fold; the console → `?inside=1` ("Inside Chief" fold), linked from How Chief works | moved |

## 3.3 A card

| Element | Now | Status |
|---|---|---|
| Kind words | **cut** on the face (the title says it); kept in done/set-aside states ("Sold · done") | cut |
| Severity dot + text (info variants) | kept | done |
| "Template wording" pill | Why? footer "Plain wording today." | moved |
| Title, body | kept; numbers are plain bold text (chips only with `?inside=1`) | done |
| (new) what it means in dollars | `.gets` box: "Sell 100 JUP ($22.32) · You get about $22.32 in USDC · At least $22.10 · network fee at most 0.001 SOL ($0.14)"; revoke "At risk: …"; clean-up "Up to 0.0172 SOL ($2.41) back" | new |
| Order card "You asked / I understood", gone order | "Your alert" / "Chief read it as", "From an alert that is no longer on your list." | done |
| Fact chips + focus a call | plain text; buttons that focus the call only with `?inside=1` | moved |
| Case file (what woke me, Claude's read, sections, news links, call ids) | Why? → "What Chief checked (N)" fold; "What woke Chief", "In short"; news links kept; call ids only with `?inside=1` | moved |
| RWA sheet | on the card face (market open/closed, issuer, premium, other issuers) | done |
| Fine print (facts, "OUR RULES") | Why?: facts as a label/value list, "Chief's rules: …" | moved |
| Simulation line | Why?: "Built and tested 6 min ago: it goes through." | moved |
| Signing steps | kept, plain ("Building a fresh transaction and testing it…", "Sending it to Solana…") | done |
| Error box (3 headings, reason, Try again) | kept; reasons mapped to plain words (`wallet.ts` plainError: cancelled, expired, slippage 0x1771, fees, simulation failed, connection, HTTP 4xx/5xx); raw text only with `?inside=1` | done |
| Sign / Review and pick / Got it / Not this one / Why? | sign buttons in dollars ("Sell for about $22.32", "Remove the permission"); "Review and pick", "Got it", "Not this one", "Why?" kept | done |
| Read-only note | owner-only buttons hidden; "Only this wallet's owner can act on this." | done |
| Not this one form | kept ("What should Chief remember?", same reasons, "Set it aside", "Cancel") | done |
| Why? drawer: lead, facts, call rows, foot | lead and facts kept; call rows only with `?inside=1`; foot: data age, wording, safety checks | done |
| Card foot "Data by Coingecko API" | **cut**: one CoinGecko credit in the footer (review) | cut |
| Closed: set aside / seen | kept, reworded | done |
| Closed: done (stamp, Solscan, receipt) | stamp "Signed", "{verb} · done", "Confirmed on Solana: +0.0412 SOL ($2.36)…", buttons "Receipt" and "View on Solscan ↗" | done |
| Closed: sent / unknown "Check" | kept word for word | done |

## 3.4 Reclaim picker

All kept (`ui/ReclaimPicker.tsx` unchanged): groups, checkboxes, burns unticked, "Review n of m", Cancel, "Are you sure?", burn
warning, "Yes, burn n and close" / "Yes, close them", "Go back", "Nothing to pick". Now inside the Clean up sheet. **done**

## 3.5 Trade tab

| Element | Now | Status |
|---|---|---|
| Sell / Buy more tabs, for/with, USDC / SOL | segmented "Sell SYM / Buy more SYM"; "Receive as / Pay with" USDC · SOL | done |
| 25 / 50 / 100% | kept | done |
| Amount input, unit, max hint, too much | kept + "≈ $X" live under the input and "That's about $Y." after the max | done |
| Get quote / Asking Jupiter | "Get quote" / "Getting the best price…" | done |
| Quote line + meta | face: "You sell X (dollars) · you get about $Y · fee at most …" and a list (get about, at the very least, network fee, "Chief takes no fee"); impact, CoinGecko gap, route, caps under "Details" | done |
| Review countdown, quote expired | "Review sale · price held 54s"; "Quote expired: get a new one" | done |
| Are you sure, unwrap note, steps, Yes / Go back | kept, with dollars | done |
| Outcome done / sent / unknown + Solscan + Close | kept, with dollars; Close → "Done" | done |
| Error box | plain words | done |
| Quote limit note | kept | done |
| (new) the Trade sheet from the quick action | picks a holding first | new |

## 3.6 Your trading

All kept in the "Your trading habits" fold: waiting / bot / too few lines, the sub, findings, suggestions ("An alert for
this", "Turn on", "I'll keep this alert", Confirm, Cancel, "● On"), sources under `?inside=1`. Foot now "What Chief
notices about your habits. Never advice to buy or sell." **done**

## 3.7 Standing orders → Alerts

| Element | Now | Status |
|---|---|---|
| Heading + sub | Add alert sheet title/sub; Alerts fold | done |
| Textarea, Enter submits, Preview / Reading…, examples | kept in the sheet (`ui/Orders.tsx` AlertForm) | done |
| Preview "I understood" + Confirm / Cancel; refused "Not yet" | "Chief reads it as" + "Turn it on" / "Change it"; "Not yet" kept | done |
| Read-only line | "Only this wallet's owner can add alerts." (form hidden) | done |
| List: words, reading, Active/Paused, last tripped, Delete | kept (pill On / Paused, "Tripped 2 h ago"); Delete now has a 6-second Undo toast (re-creates it) | done |
| Order preview limit note | next to Preview | done |

## 3.8 Run console

Unchanged (`ui/Console.tsx`), shown only with `?inside=1` ("Inside Chief: the run console" fold), linked from How Chief
works ("Watch a look, call by call"). "Run now" with its limit and refusals is now **Check now** under the total
(`.check-now`, `.check-note`) for every wallet, as Run now was. Trigger word "hourly run" → "regular check". **moved**

## 3.9 Check-ins

`ui/Panels.tsx` Timeline in the "Activity" fold: strip, list, Show all; wording for every 4 hours and "wake-ups on a sharp
move". **done**

## 4 to 6. Demo, samples, pasted

Same page; banner "You're looking at someone else's wallet, read-only." + "Connect yours" (signed out) or "Back to your
wallet" (signed in); kicker names the example; owner-only controls hidden; Check now, Why? still work. **done**

## 7. Your own wallet: every state

First run in progress (status + skeletons, no jumps), after first run, Your trading states, Why drawer, signed + receipt,
not sent, unknown, trade quote, trade unknown, quote failed, holding Why asking/answer, Check now refused, set aside,
order preview failed, account switched, disconnected, reload read-only, empty wallet ("Chief hasn't looked…" /
holdings empty line), Claude budget out ("Plain wording today."), CoinGecko budget out (the budget notice, amber). **done**

## 7b. Receipt

| Element | Now | Status |
|---|---|---|
| Kicker "Receipt · run {id}" | **cut** from the face; the run id is in "How this is verified" (memo line) | cut |
| H1 "Hash matches ✓" etc. | H1 = what you did, in dollars ("You sold 100 JUP for about $22.32 in USDC", "You got back 0.0412 SOL ($2.36)", "You removed a permission on your DLG"), from the card the signature belongs to (server: `/api/runs/…?tx=` adds `receipt`, display only); pills "Confirmed on Solana" and "Verified ✓" / "Doesn't check out" / "Checking…" | done |
| Summary line (wallet, time, headline) | time under the H1; card, wallet (Solscan), "Chief's fee: None", "What Chief saw" | done |
| Checks panel | "How this is verified" fold (open when a check fails), the same two checks in plain words | moved |
| Hex list, memo, Solscan tx | in the fold; "View on Solscan" up top | moved |
| How the hash is made + show the exact text | the formula is in the README; "Show the exact record that was fingerprinted" stays in the fold | moved |
| The run (trigger, took, cards, held back, spend) | in the fold; spend only with `?inside=1` | moved |
| Every call in this run | only with `?inside=1` | moved |
| "Open this wallet's inbox" | "Open this wallet" at the top | done |
| Error page (404, HTTP 403) | "We can't find that receipt" / "This receipt is private" with plain sentences, "Back to Chief"; no HTTP codes | done |

## 9. Internals a normal user could see

| Text | Now |
|---|---|
| Powered/Data by Coingecko, Helius/Jupiter/Claude line | one "Powered by CoinGecko API" in the footer; the rest on How Chief works |
| Short addresses | kept where they identify a wallet (kicker, account chip, prompts) |
| Short mint after a duplicate symbol | kept (tells real from fake) |
| "CoinGecko can't price", "(CoinGecko PnL)" | "N tokens without a price"; "You paid … on average" |
| STREAMING / POLLING | `?inside=1` only |
| "Written by Claude…" / template lines | cut from the brief; card Why? foot says it plainly |
| "fear and greed 9" | the market line's tooltip |
| "Template wording" pill | "Plain wording today." in Why? |
| "✓ Simulated …" | Why?: "Built and tested …: it goes through." |
| Case file labels, call ids | Why? fold; call ids `?inside=1` |
| Trade meta, "Asking Jupiter…" | under Details; "Getting the best price…" |
| "Rules in code… Claude only cites them." | "From the cards you set aside. Forget any of them whenever you like." |
| Memory bar legend | kept (it's the visible effect of a rule) |
| Check-ins "Claude is only asked…" | cut |
| Run console, call notes, footer, held back, errors, Run now refusals | `?inside=1` only (Check now refusals stay, in words) |
| Why? drawer call rows, "data 6 min old" | call rows `?inside=1`; data age in plain words in the foot |
| "Receipt: what the agent saw ↗" | "Receipt" button |
| Receipt run id, hashes, formula, spend, agent name | in the verify fold / README / `?inside=1` |
| Receipt "HTTP 403" | plain sentence |
| Mock banners "?mock=1" | kept (mock only) |
| Raw wallet/Solana errors | `plainError` map; raw only with `?inside=1` |
| Danger Zone rows | the Danger Zone builder |

## Not done or for the lead

- Receipt dollars use the prices of the look the card was signed from (stored snapshot); a trade from the Trade sheet
  has no receipt (as before).
- Plan B's holding sheet, spam hiding and the sticky one-line header summary were not in this task's list; not built.
- Code names `hourlyFrom` / `startHourly` and a few worker comments still say "hourly"; renaming them touches stored state.
