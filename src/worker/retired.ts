// The example wallets the page no longer shows (those until Dec 12, and the Dec 12 default), kept apart from the agent so tests can read the list.
import { DEMO_WALLET, SAMPLE_WALLETS } from "../web/config";

/**
 * The example wallets the page showed until Dec 12 (the demo and three samples), replaced by new ones. Their public
 * agents would otherwise keep checking every few hours for a week, for nobody. While an address here is still one of the
 * page's examples (DEMO_WALLET, SAMPLE_WALLETS) nothing changes; once it is not, its agent does nothing on its own
 * (agent.ts retiredExample) unless its real owner signs in and opens it, as for any wallet.
 */
export const RETIRED_EXAMPLES: ReadonlySet<string> = new Set([
  "FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT",
  "7ANWqbfHRqRr4Y7KgZguXJXoPk3HFoWLqq6ET8e9HRmb",
  "BNViKxmXDoEs4heJB2S9fC6fRaQ4dbd3fe3wtsnhfgTR",
  "DGoxevJPE6tCu9rpYt6PAjQ6ZX4gW5agBbW464oJnTRw",
  // The default from Dec 12 to Dec 13 (an active trader that sold down to $26): replaced as the default on Dec 13.
  "2yhkZpKMvDtv2HBu8cc8qnhHuxeUtANXFKFtefChwN15",
]);

/** Whether an address is one of the page's examples now. */
export const isListedExample = (address: string) => address === DEMO_WALLET || SAMPLE_WALLETS.some((s) => s.address === address);
