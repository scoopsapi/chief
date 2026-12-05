# Danger Zone redesign: where every inventoried piece lives now

Source: `~/Desktop/longtail-audit/INVENTORY.md` section 8 (every row) and the Danger Zone rows of section 9. Each row
says where it lives in the redesigned page (plan B's structure in plan A's look) and its status. Nothing was dropped
silently: the only removals are marked **cut**, with the reason and where its job went.

Places: **Page** = `/danger` (`ui/danger/DangerZone.tsx`), one page; **Breakout chapter** (`Breakout.tsx`, `#dz-breakout`);
**Plan chapter** (`PlanChapter.tsx`, `#dz-plan`); **Set up sheet**, **Manage sheet**, **Add a rule sheet** (`Sheets.tsx`);
folds use the shared `Details` (brand kit).

Status: ✅ kept as is · ✏️ kept, reworded or moved · ➕ new · ✂️ cut (said why)

## Common pieces

| Inventory row | Where it lives now | Status |
|---|---|---|
| Back link "‹ Danger Zone" | One page: the tiles at the top jump to each chapter; the header's Danger Zone link returns to the top | ✂️ cut (no second page to go back from) |
| One-line page "Sign in with your wallet to use the Danger Zone." (home, signed out) | Page top, signed out (same words) | ✅ |
| "The Danger Zone isn't available for this wallet." (breakout: signed out / not allowlisted) | Breakout chapter: Breakout's public record, "Following is invite-only for now" (owner-approved) | ✏️ |
| "Sign in with your wallet to set a plan." (plan, signed out) | Plan chapter, signed out (same words) | ✅ |
| "Plans are closed during the beta." (plan, closed, no plan) | Plan chapter (same words) | ✅ |
| "This couldn't be loaded right now ({reason}). Try again" | Each chapter's loading state, with Try again (same words) | ✅ |
| "Are you sure?" box (what happens, step line, "Yes, …", "Go back") | Inside every sheet flow (`parts.tsx AreYouSure`, unchanged) | ✅ |
| Step lines ("Building the transaction…", "Check your wallet to sign…", "sign 2 of 4…", "Sending and waiting…") | Same, inside the sheets | ✅ |
| Outcome boxes: every failure heading, "Done: …", "Sent: waiting…", "We couldn't confirm it went out", "It reached Solana but failed: nothing changed", Solscan links, Close | Same words (`parts.tsx Failure`, `Sent`), inside the sheets; setup prefixed "Step n of 4:" | ✅ |
| Address links "abcd…wxyz ↗" | Account details fold (both chapters), setup summary, plan fees | ✅ |
| 30-s reload | Page (both chapters) | ✅ |

## 8.1 Danger Zone home

| Inventory row | Where it lives now | Status |
|---|---|---|
| Signed out | Page: band, "Danger Zone", the sign-in line; Breakout's public record; the plan chapter's sign-in line | ✏️ |
| Signed in, not allowlisted, plans closed: plan card only, "Closed during the beta" | Top: the plan's tile only, "Closed during the beta"; Breakout chapter: public record | ✏️ |
| Signed in, allowlisted, plans open: both "Not set up" | Top: both tiles "Not set up" (Breakout's says "Allowlisted wallets only."); each chapter's setup button | ✏️ |
| Mock combinations | Sample chips in the mock banner (both rows always), plus new samples: revoked, Solana allowance used up (both), plans full, set up with nothing yet | ✏️ ➕ |
| Kicker "Danger Zone · not financial advice · at your own risk" | The amber band: "Danger Zone · Real money, traded automatically inside limits on chain. Not financial advice." | ✏️ |
| H1 "The Danger Zone" | H1 "Danger Zone" | ✏️ |
| "Separate features, each with its own account…" | Top (nothing set up): three plain lines; and the closing line "Each account is separate…" | ✏️ |
| Feature card "Follow Breakout" (line, status pill, value, "Open ›") | Tile: title, status, value, change since you started, chevron (jumps to the chapter, URL /danger/breakout) | ✏️ |
| Feature card "Set your plan" (status incl. "Closed during the beta", "Not available right now"; value; closed note; "Open ›") | Tile: same statuses plus "Full for now"; value and change; the closed note | ✏️ ➕ |
| (new) "Money Chief trades for you" total | Top: combined value and change since you started (money moved never counted) | ➕ |

## 8.2 The warning gate

| Inventory row | Where it lives now | Status |
|---|---|---|
| Kicker "Danger Zone · read this first" | Set up sheet: "Read this first" | ✏️ |
| H1 (Breakout / plan) | Set up sheet heading: "Chief trades real money for you, without asking each time." / plan's unchanged | ✏️ |
| Re-accept note | Set up sheet (same sentence; "Your money controls stay open either way, under Manage"); chapter banner "The warning's wording changed" with "Read it again" | ✏️ |
| Numbered warning, Breakout's 7 points and the plan's 7 | Five short lines that match the permissions on chain (`Gate.tsx FIVE`); the full 7-point text word for word in the "Read the full warning" fold | ✏️ |
| Checkbox "I have read all of this and I accept the risk." | Same | ✅ |
| Typed sentence (ACCEPT_PHRASE / PLAN_ACCEPT_PHRASE), "Not exact yet…" | Same (contract unchanged; ACCEPT_VERSION not raised) | ✅ |
| Accept / Leave | Same; Leave closes the sheet | ✏️ |
| Re-accept with an account: "Your money controls stay open without accepting" + status, controls, vault, gas | Chapter stays fully visible; banner says what waits; Manage sheet works (sizing hidden until accepted; Add money waits, said plainly) | ✏️ |

## 8.3 Follow Breakout

| Inventory row | Where it lives now | Status |
|---|---|---|
| Header kicker, H1 (not set up / set up), "You can lose everything…" | Chapter title "Follow Breakout", state pill, one line; the band says the risk | ✏️ |

### 8.3.1 Setup

| Inventory row | Where it lives now | Status |
|---|---|---|
| H2 "Set up your follow account" + text | Set up sheet, after the warning (same words) | ✅ |
| Fields (deposit, daily cap, per swap) and their errors | Same labels and errors | ✅ |
| "Review what this sets up" → summary (deposit, permissions, stop flag, Chief key, owner) with links | Same | ✅ |
| "The 4 steps" with pills | Same | ✅ |
| "Set it up", "Change the amounts", "Sign step n of 4: …", "Try step n again", "Check again and carry on" | Same | ✅ |
| "Are you sure?" with deposit and limits; "Yes, sign step 1 of 4" | Same | ✅ |
| Done: "Done: your follow account is set up on Solana" + links; "Go to the account" | Same; closes the sheet onto the chapter | ✏️ |
| (resume) setup under way | Chapter line "Your setup is under way: n of 4 steps are on Solana." + "Carry on setting up" | ➕ |

### 8.3.2 Running / paused / stopped / problem

| Inventory row | Where it lives now | Status |
|---|---|---|
| Status panel: "● Watching Breakout" / Paused / Stopped / Problem + text | Chapter state: "Following Breakout" / "Paused" / "Stopped" / "Needs a look" / "Key removed" / "Halted" (flag missing), one sentence each | ✏️ |
| Facts: Feed, Breakout's last event, Last check | Account details fold ("Trade signals", "Breakout's last event", "Last check") | ✏️ |
| Your controls: heading and sub | Manage sheet (title "Manage Breakout · $49.12"), its summary line | ✏️ |
| Pause following / Resume following (+ confirm, note) | Manage sheet, up front (same words) | ✅ |
| Raise / Lower the stop flag | Manage → Emergency: "Stop all trading" / "Resume trading" (confirm names the stop flag) | ✏️ |
| Withdraw (chips, amount, Max, over check, confirm, done, empty vault) | Manage sheet, up front (same words; dollars added) | ✅ |
| Revoke Chief's key (red; confirm; done) | Manage → Emergency: "Remove Chief's key" (same confirm text; "Yes, remove it and sign") | ✏️ |
| (new) Add money | Chapter button + Manage sheet: amount, quick amounts, room left, review, wallet, result | ➕ |
| Open copies table | "Open copies": a card per copy (cost, worth now, change, Breakout's plan in words, Solscan) | ✏️ |
| Results: heading, explainer, two totals | "Trade by trade" fold (same explainer and totals); value block: "You, for real" vs "Breakout, on paper" bars | ✏️ |
| Results: vault value chart | Value block (marks for money added or taken out) | ✏️ |
| Results table (rows, missed, before you followed, links) | "Trade by trade" fold, same table; on a phone each row stacks with labels (no cut-off) | ✏️ |
| Results "#41" sequence numbers | Kept in the trade-by-trade table only | ✅ |
| Journal (rows, states, notes, Show all) | "Latest" (3 rows in plain words) + "All activity" fold with the full journal (same rows) | ✏️ |
| The account: vault, track it yourself, limits, every address, set-up txs | Account details fold | ✏️ |
| Sizing and limits (fixed/share, fields, save, adjusted note) | Manage sheet "How much Chief copies"; the adjusted note in words (was "perTradeUsd") | ✏️ |

## 8.4 Set your plan

| Inventory row | Where it lives now | Status |
|---|---|---|
| Header kicker, H1, line, "New plans are closed…; yours keeps working." | Chapter title "Your plan" / "Set your plan", line, the closed note | ✏️ |

### 8.4.1 Plan setup

| Inventory row | Where it lives now | Status |
|---|---|---|
| H2 "Set up your plan" + text | Set up sheet (same) | ✅ |
| Fields (deposit 20, cap 10, swap 5), "At most $100 during the beta." | Same | ✅ |
| Token list (textarea, errors, Check, names, failures, "Remove the token…", no-check line) | Same (`PlanTokens.tsx` unchanged) | ✅ |
| Gas paragraph | Same | ✅ |
| Review → summary, steps, "Are you sure?", done, "Go to your plan" | Same | ✅ |
| (new) Plans full | Chapter: "Plans are full for now, check back soon." (server `PLANS_FULL`) | ➕ |

### 8.4.2 Plan page

| Inventory row | Where it lives now | Status |
|---|---|---|
| Status ("● Running" etc.) + facts (Value, Rules, Gas left) | Chapter state; value block; "Your rules · n on · n of 10"; fees in Account details and Manage | ✏️ |
| Holdings table + chart | "What the plan holds": rows with logo, amount, value, cost, change; the value block has the chart | ✏️ |
| Your rules (label, H2, intro, list, n of 10, "Rule on:", accept / full lines, Add a rule) | "Your rules" section (same lines; Add a rule above the list, opens the sheet) | ✏️ |
| Each rule: reading, pills, fired, "The exact rule", "You said", Pause/Resume/Delete + confirms | Same, plus "how near the trigger is" (`nearTrigger`) | ✏️ ➕ |
| Add a rule: tabs, form (8 kinds, token, fields, once, problems), Check this rule | Add a rule sheet (same form); a sell's share shows dollars | ✏️ |
| Own words: textarea, Read it | Same, in the sheet | ✅ |
| Preview: Chief reads it as, exact rule, Turn on / Change, Are you sure | Same, in the sheet | ✅ |
| Refused rule | Same, in the sheet | ✅ |
| (new) Market panel | Add a rule sheet: name, logo, price, 24 h, 7 d, 7-day chart with the trigger line, the gap in words | ➕ |
| Your controls (plan words) | Manage sheet (same flows; Emergency as for Breakout: "Remove the trading key") | ✏️ |
| Journal (rule lines, "Note from your rule", empty line) | Latest + All activity fold (same rows) | ✏️ |
| The account (vault, every address, "Trading key") | Account details fold | ✏️ |
| Gas panel: SOL, text, low warning, Top up gas, Return gas | Manage sheet "Fees: 0.0142 SOL ($2.59)", "Top up fees", "Return the fee SOL to my wallet"; chapter banner only when low | ✏️ |
| Tokens it may buy + Change tokens (2 steps, between state) | Manage sheet "Tokens this plan may buy" (same flow and words) | ✏️ |
| Limits (3 fields, save, adjusted, invalid) | Manage sheet "How much your rules may buy" (same) | ✅ |
| Footnote "Set up 3 days ago." | Account details "Set up" | ✏️ |

## Section 9: Danger Zone internals a user could see

| Inventory row | Now | Status |
|---|---|---|
| Mock banner names "?mock=1" | Same (mock only) | ✅ |
| Solscan address and signature links | Account details fold, copies' and activity rows' "Solscan ↗", trade by trade | ✏️ |
| "Squads smart account", "Squads' permission feature (version 0.1)", "Jupiter's shared-accounts swap", "address table" | Setup summary and the full-warning fold only; the five lines say it plainly | ✏️ |
| Feed "Signed pushes…" / "public site" | Account details "Trade signals" | ✏️ |
| Journal states "claimed", "sent", "landed"… | The full journal (All activity) keeps them; Latest uses plain verbs | ✏️ |
| Settings note "perTradeUsd" | Fixed: words ("the amount per copy") | ✏️ |
| Results "#41", "(paper)" vs "(on chain)" | Trade by trade only | ✅ |
| Token check lines with full mints | Same (setup / change tokens) | ✅ |
| "Gas left 0.0184 SOL", "The trading key's SOL" | "Fees: 0.0184 SOL ($3.35)" | ✏️ |
| Raw wallet/Solana error text | Unchanged mapping (`errorText`); the outcome heading always says what happened to the money first | ✅ |

## Test changes (each still proves the same behaviour)

All in `test/e2e/danger-page.e2e.ts`, `danger-plan.e2e.ts`, `danger-review2.e2e.ts`, `follow-setup-page.e2e.ts` and
`support/danger-page.ts`:

1. `settle()` waits for the band and for no `.skeleton` (several chapters load at once now).
2. Controls, setup, rules, fees, tokens and limits are reached by opening their sheet first (`startSetup`, `manage`,
   `addRule`, `emergency`); trade by trade, all activity and account details by opening their fold (`fold`).
3. Renamed controls: "Raise/Lower the stop flag" → "Stop all trading"/"Resume trading" ("Yes, stop all trading and
   sign"); "Revoke Chief's key"/"Revoke the trading key" → "Remove Chief's key"/"Remove the trading key" ("Yes, remove it
   and sign"); "Top up gas" → "Top up fees"; "Return gas to my wallet" → "Return the fee SOL to my wallet". Same
   confirm texts and outcomes.
4. Headings: "Watching Breakout" → "Following Breakout"; "Problem" → "Needs a look"; a revoked account "Key removed".
5. Not invited / signed out: "one line and nothing more" → Breakout's public record with following locked and no
   warning, setup, controls, results, journal, inputs (`publicOnly`). Owner-approved change.
6. The warning's seven points are checked in the "Read the full warning" fold (the five lines are checked too).
7. Status facts moved: the plan's value from the value block, rules count from "Your rules", fees from the Manage
   sheet; holdings as rows (`.dz-hold`) instead of a table.
8. Re-accept: the chapter stays visible (holdings, activity); only setup, new copies, adding money and adding/resuming
   rules wait. The test checks those wait and that every money control works.
9. Closed plans: the line is checked within the plan chapter (the page also shows Breakout's chapter).
10. Added: Add money (Breakout: put in grows, gain unchanged, chart marked, cancel counts nothing, revoked refuses; plan:
    the $100 limit counts everything put in), plans full, the market panel and its refusal, every new state, the
    combined total. `redesign-server.e2e.ts` covers the routes.
