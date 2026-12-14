// How Chief works: what it does and what it can't, when it looks, where the numbers come from, how a receipt is
// checked, and your limits. The run console (every call of a look) is one link away for the curious.
import { MOVE_PCT, WINDOW_MIN } from "../../worker/watcher.logic";
import { DEMO_WALLET, solscanAccount } from "../config";

/** The swap guard's program on Solana mainnet (README, "How Solana is used"; its upgrade authority is removed). */
const SWAP_GUARD = "35To1ASpyPs2baVuXvjAcrGCXvkjjAqY6fp9KzhKzSXZ";
import { YourLimits } from "./Limits";
import { useEffect, type ReactNode } from "react";
import { Icon } from "./icons";

export function How({ me, onDanger }: { me: string | null; onOpen?: (wallet: string, kind: "demo") => void; onDanger: () => void }) {
  // Opened at a section (/how#how-solana from the home page): go to it once the page is drawn.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);
  return (
    <main id="main" className="how">
      <header className="how-head">
        <p className="home-kick">Chief by Bumpwise</p>
        <h1 className="how-h">How Chief works</h1>
        <p className="how-lead">Chief is a chief of staff for your Solana wallet. It watches what you hold, tells you plainly what changed and why, and gets things ready for you to sign. Nothing leaves your wallet without your signature.</p>
      </header>

      <section className="how-grid" aria-label="What Chief does">
        <Step icon="eye" t="It watches">
          Chief looks at your wallet every 4 hours. Between looks it keeps an eye on prices, and a move of {MOVE_PCT}% or more within {WINDOW_MIN} minutes wakes it at once.
        </Step>
        <Step icon="spark" t="It explains">
          When something moves, it checks the trades, the biggest holders, the news, the token's sector and the money in its market, and tells you why in a sentence.
        </Step>
        <Step icon="bell" t="It suggests">
          Only when something needs you: an old permission that can still move your tokens, a position falling apart, SOL stuck in empty accounts, or one of your own alerts.
        </Step>
        <Step icon="memory" t="It remembers">
          Tell it "not this one" and why. It takes that into account next time, and you can make it forget.
        </Step>
      </section>

      <section className="c-card how-sec" aria-labelledby="how-cant">
        <h2 id="how-cant">What Chief can't do</h2>
        <ul className="how-list">
          <li>Move anything from your wallet without your signature. Every transaction is built and tested first, and you approve it in your own wallet.</li>
          <li>Send your money anywhere but your own wallet. Sales land in your account; clean-ups return the small SOL deposit in each empty account to you.</li>
          <li>Charge a fee. Chief takes nothing; you pay only Solana's network fee, which your wallet shows before you sign.</li>
          <li>Act for someone else's wallet. Anyone can look at a wallet; only its owner can act on it.</li>
        </ul>
        <p className="how-small">
          The Danger Zone is the one exception you choose yourself: a separate account you fund, where Chief trades inside limits the blockchain enforces.{" "}
          <a
            href="/danger"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              onDanger();
            }}
          >
            Read about the Danger Zone
          </a>
          .
        </p>
      </section>

      <section className="c-card how-sec" id="how-solana" aria-labelledby="how-solana-h">
        <h2 id="how-solana-h">How Chief uses Solana</h2>
        <ul className="how-list">
          <li>It reads your wallet straight from Solana: your SOL and every token account, empty ones included.</li>
          <li>You sign in with your Solana wallet: one signed message, which costs nothing and can't move funds.</li>
          <li>Every action it suggests (taking back an old approval, selling or trading a holding, closing empty accounts) is a Solana transaction Chief builds and simulates first, and checks again when you tap. You sign it in your own wallet, and it carries a short note tying it to the look that proposed it.</li>
          <li>
            The optional Danger Zone, for experienced users, trades from a separate Solana account whose only owner is your wallet. A small guard program on Solana mainnet checks every swap before and after it runs; its upgrade authority was removed, so its code can no longer be changed.{" "}
            <a href={solscanAccount(SWAP_GUARD)} target="_blank" rel="noreferrer">
              The guard program on Solscan
            </a>
            . Not audited.
          </li>
        </ul>
      </section>

      <section className="c-card how-sec" aria-labelledby="how-data">
        <h2 id="how-data">Where the numbers come from</h2>
        <dl className="facts">
          <div>
            <dt>Prices, pools, trades, holders, news, your profit and loss</dt>
            <dd>CoinGecko API</dd>
          </div>
          <div>
            <dt>Your token accounts and balances</dt>
            <dd>Helius</dd>
          </div>
          <div>
            <dt>Trade quotes and routes</dt>
            <dd>Jupiter</dd>
          </div>
          <div>
            <dt>The market's mood</dt>
            <dd>Bumpwise Traders</dd>
          </div>
          <div>
            <dt>The wording</dt>
            <dd>Claude, with every number filled in by Chief's own code</dd>
          </div>
        </dl>
        <p className="how-small">Thresholds, labels and anything called one of Chief's rules are Chief's own judgments, not CoinGecko's.</p>
      </section>

      <section className="c-card how-sec" aria-labelledby="how-receipt">
        <h2 id="how-receipt">How a receipt is checked</h2>
        <p>
          Each time Chief looks at a wallet it keeps a record of everything it read. A transaction you sign from Chief carries a short fingerprint of that record. When you open its receipt, your browser works the fingerprint out again from the record and compares it with the one on Solana. If they match, the receipt says Verified.
        </p>
      </section>

      <section className="c-card how-sec" aria-labelledby="how-limits">
        <h2 id="how-limits">Your daily limits</h2>
        <p className="how-small">Looks and questions cost real API calls, so each person gets a fair share a day. Chief's own checks of your wallet are never counted.</p>
        <YourLimits me={me} />
      </section>

      <section className="how-sec how-inside" aria-labelledby="how-inside-h">
        <h2 id="how-inside-h">For the curious</h2>
        <p className="how-small">
          Chief's source explains every part in its README.{" "}
          {/* A full load: ?inside=1 is read once, at load, and then kept as you move around. */}
          <a href={`/?inside=1&w=${DEMO_WALLET}`} className="how-inside-link">
            Watch a look, call by call
          </a>
          .
        </p>
      </section>
    </main>
  );
}

function Step({ icon, t, children }: { icon: "eye" | "spark" | "bell" | "memory"; t: string; children: ReactNode }) {
  return (
    <div className="c-card how-step">
      <span className="ico ico-cobalt">
        <Icon name={icon} />
      </span>
      <h2 className="how-step-t">{t}</h2>
      <p>{children}</p>
    </div>
  );
}
