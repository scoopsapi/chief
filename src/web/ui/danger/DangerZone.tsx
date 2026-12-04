// /danger: the Danger Zone page. Only for a signed-in wallet the server allows (GET /api/follow/state); anyone else
// sees one line saying it isn't available. Past the warning (Gate), the owner sets up the follow account (Setup), then
// sees its status, controls, open copies, journal and results. Talks only to the follow routes (api.ts) or, under
// ?mock=1, to the follow mock.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ACCEPT_VERSION, type FollowState } from "../../../core/follow/contract";
import { liveFollowActions } from "../../api";
import { mockFollowActions } from "../../mock/follow";
import { FOLLOW_SCENARIOS, SCENARIO_LABEL, setFollowScenario, useFollowScenario } from "../../mock/followScenario";
import type { Signer } from "../../wallet";
import { errorText } from "../../wallet";
import { Gate } from "./Gate";
import { Results } from "./Results";
import { Controls, Journal, Positions, SettingsPanel, StatusPanel, VaultPanel } from "./Running";
import { RulesPanel } from "./Rules";
import { MOCK_RULE_WORDS } from "../../mock/followRules";
import { Setup } from "./Setup";

const REFRESH_MS = 30_000;

function MockBanner() {
  const scenario = useFollowScenario();
  return (
    <div className="banner dz-banner" role="note">
      <p>
        <strong>Sample data.</strong> Mock mode is on (?mock=1). Addresses, tokens and signatures are made up; signing is simulated and nothing is sent.
      </p>
      <div className="chips" role="group" aria-label="Sample state">
        {FOLLOW_SCENARIOS.map((s) => (
          <button key={s} className={`chip ${s === scenario ? "chip-on" : ""}`} aria-pressed={s === scenario} onClick={() => setFollowScenario(s)}>
            {SCENARIO_LABEL[s]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function DangerZone({ me, meKnown, mock, getSigner }: { me: string | null; meKnown: boolean; mock: boolean; getSigner: () => Promise<Signer> }) {
  const actions = useMemo(() => (mock ? mockFollowActions() : me ? liveFollowActions(getSigner, me) : null), [mock, me, getSigner]);
  const scenario = useFollowScenario(); // only changes under ?mock=1
  const [state, setState] = useState<FollowState | null | undefined>(undefined); // undefined: still loading
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!actions) return;
    try {
      setState(await actions.state());
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [actions]);

  useEffect(() => {
    if (mock) {
      setState(undefined);
      void reload();
      return;
    }
    if (!meKnown) return;
    if (!me) {
      setState(null);
      return;
    }
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [mock, me, meKnown, reload, scenario]);

  useEffect(() => {
    document.title = "Danger Zone · Chief of Staff";
    return () => {
      document.title = "Chief of Staff";
    };
  }, []);

  let body;
  if (state === undefined && !loadError) body = <div className="skeleton" aria-hidden="true" />;
  else if (state === undefined || (loadError && !state))
    body = (
      <p className="dz-na" role="alert">
        The Danger Zone couldn't be loaded right now ({loadError}).{" "}
        <button className="btn-link linklike" onClick={() => void reload()}>
          Try again
        </button>
      </p>
    );
  else if (state === null || !state.allowed || !actions) body = <p className="dz-na">The Danger Zone isn't available for this wallet.</p>;
  else if (state.accepted?.version !== ACCEPT_VERSION) {
    // Setup and following wait for acceptance; the controls that protect money never do.
    const hasAccount = state.status !== "not_set_up" && state.account !== null;
    body = (
      <>
        <Gate actions={actions} again={state.accepted !== null} hasAccount={hasAccount} onAccepted={() => void reload()} />
        {hasAccount && state.account && (
          <section className="dz-reaccept-controls" aria-labelledby="dz-keep-h">
            <h2 id="dz-keep-h" className="section-h">
              Your money controls stay open without accepting
            </h2>
            <p className="dz-text">Pausing, the stop flag, withdrawing and revoking only protect your money, so they never wait for the warning above.</p>
            <div className="dz-grid">
              <div className="dz-col">
                <StatusPanel state={state} waiting />
                <Controls state={state} actions={actions} onChanged={() => void reload()} />
                <RulesPanel state={state} actions={actions} canAdd={false} onChanged={() => void reload()} />
              </div>
              <div className="dz-col dz-side">
                <VaultPanel account={state.account} />
              </div>
            </div>
          </section>
        )}
      </>
    );
  }
  else
    body = (
      <>
        <header className="dz-top">
          <p className="kicker kicker-caution">Danger Zone · not financial advice · at your own risk</p>
          <h1 className="dz-h">{state.status === "not_set_up" ? "Follow Breakout from an account you own." : "Following Breakout, from an account you own."}</h1>
          <p className="dz-text">You can lose everything in this account. Chief trades from it automatically, within your limits, without asking each time.</p>
        </header>
        {state.status === "not_set_up" || !state.account ? (
          <Setup actions={actions} under={state.setup} onDone={() => void reload()} />
        ) : (
          <div className="dz-grid">
            <div className="dz-col">
              <StatusPanel state={state} />
              <Controls state={state} actions={actions} onChanged={() => void reload()} />
              <RulesPanel key={scenario} state={state} actions={actions} canAdd onChanged={() => void reload()} demoWords={mock ? MOCK_RULE_WORDS[scenario] : undefined} />
              <Positions state={state} />
              <Results state={state} />
              <Journal state={state} />
            </div>
            <div className="dz-col dz-side">
              <VaultPanel account={state.account} />
              <SettingsPanel state={state} actions={actions} onSaved={() => void reload()} />
            </div>
          </div>
        )}
      </>
    );

  return (
    <main id="main" className="danger">
      {mock && <MockBanner />}
      {body}
    </main>
  );
}
