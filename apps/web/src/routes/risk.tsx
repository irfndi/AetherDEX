import { createFileRoute } from "@tanstack/react-router"
import { DisclosureList, DisclosurePage, DisclosureSection } from "../components/DisclosurePage"

export const Route = createFileRoute("/risk")({
  component: RiskPage,
})

export function RiskPage() {
  return (
    <DisclosurePage
      title="Risk disclosures"
      lead="Concentrated liquidity can lose money, quickly and by more than the fees you earn. This page states the main risks in plain language, including what fees you will pay, where custody sits on each deposit path, and what automation can and cannot do. It is a template that requires counsel review, and it makes no promise about returns."
    >
      <DisclosureSection heading="The short version">
        <DisclosureList
          items={[
            "You can lose some or all of a deposit. Impermanent loss can exceed pool fees earned, positions outside their price range earn no pool fees, and token prices can fall to zero.",
            "A 0.1% entry fee applies to deposits routed through the AetherDEX v4 router and the v3 zap. Swaps through this interface carry no AetherDEX protocol fee; Uniswap pool fees on swaps go to liquidity providers. Each new charged deposit pays the entry fee again.",
            "Custody depends on the path. A v4 router deposit records your claim in the router contract's ledger. A v3 zap mints the Uniswap v3 position NFT to your wallet. They are not the same thing, and only one of them puts a Uniswap NFT in your wallet.",
            "This is pre-deployment, unaudited software. It may be on testnet, where assets have no mainnet value, or have no contracts deployed at all. An audit, when one exists, covers a specific commit and still does not make software safe.",
            "TP/SL and automation are execution instructions with limits, not guaranteed sale prices, and not guaranteed execution at all. A TWAP can be stale, unavailable, or far from the price you can trade at.",
            "No page, pool badge, or estimate in this app promises an APR, a yield, or a profit. If anyone shows you one, treat it as marketing you should not trust.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="You can lose money providing liquidity">
        <p>
          When you provide concentrated liquidity, the pool automatically swaps one token for the other as price moves,
          inside the range you chose. If price moves against your position, you end up holding more of the token that
          fell and less of the token that rose. That divergence loss, often called impermanent loss, is realised when
          you withdraw, and it can be larger than the pool fees you collected. Loss-versus-rebalancing analysis reaches
          the same conclusion from a different direction: frequent price movement taxes a passive position even when
          headline fee income looks healthy.
        </p>
        <DisclosureList
          items={[
            "Narrow ranges concentrate both fee earning and divergence loss. A very tight range earns fees fast while price stays inside it and earns nothing once price leaves, while holding a one-sided position in the falling token.",
            "A wide or full-range position earns a thinner share of fees but diverges more slowly. Neither choice is safer in all markets; they trade earnings rate against loss exposure.",
            "Fees are only earned while the position is in range and only when traders pay them. Low-volume pools can earn nothing for long periods while still exposing you to price moves.",
            "Pool statistics such as volume and fees in this interface come from an indexer and chain reads. They can be stale, incomplete, or zero on a fresh deployment. They are not a forecast.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Fees reduce what you actually deposit and earn">
        <p>
          The AetherDEX entry fee is 0.1% of the gross amount a charged deposit contract pulls from your wallet, taken
          before the swap and mint inside the same transaction and sent to the treasury address baked into the deployed
          contract. The fee is charged on the amount presented, so headroom you present for slippage can also be
          charged, and refunds come back net of the fee. Small amounts can round down to a zero fee because the
          calculation floors to whole base units.
        </p>
        <DisclosureList
          items={[
            "Illustration only, not a forecast: depositing once and holding for a year pays 0.1% of principal once. Re-depositing monthly through a charged path pays about 1.2% of principal per year in entry fees alone, before impermanent loss, gas, and pool fees. Weekly re-deposits through a charged path cost about 5.2% of principal per year on the same arithmetic.",
            "The fee is charged whether the position later loses money or not. Unlike fees taken as a share of earned pool fees, an entry fee is not refunded when a position underperforms.",
            "Swaps built through this interface pay no AetherDEX protocol fee. The pool fee on a swap belongs to liquidity providers under Uniswap's rules. Do not confuse the pool fee percentage on a pool page with the AetherDEX entry fee; they are different charges on different events.",
            "Gas is charged by the network on every transaction, including approvals, deposits, withdrawals, and failed transactions. On expensive networks, closing and reopening small positions can cost more in gas than the position can earn.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Where custody sits depends on the deposit path">
        <DisclosureList
          items={[
            "V4 router deposits: the AetherDEX router contract owns the PoolManager position and keeps the ledger that says which wallet it belongs to. You do not receive a transferable Uniswap position NFT for that path, and the position will not appear as a standard Uniswap NFT in your wallet. Withdrawing requires the router contract to work and to recognise your wallet as the ledger owner. If the router contract is paused, broken, or upgraded away, your exit depends on whatever migration or recovery path exists at that time. None is promised here.",
            "V3 zap deposits: the zap executor swaps and mints through Uniswap's canonical v3 position manager with the NFT recipient set to your wallet. You hold the standard v3 NFT directly. The zap contract still has to execute correctly in that one transaction, and the entry fee still applies.",
            "Position manager receipts, where offered: an ERC721 receipt from AetherPositionManager represents the position. Whoever holds the receipt token controls the claim, so transferring, selling, or losing the receipt token is equivalent to transferring or losing the position claim.",
            "Direct Uniswap deposits: your claim follows Uniswap's own contracts and interface terms, not AetherDEX's. AetherDEX cannot help you recover a position created outside its routing contracts.",
          ]}
        />
        <p>
          Marketing language such as non-custodial must be read with this section. AetherDEX never holds your private
          key, and funds move only in transactions your wallet signs (or, for TP/SL execution, in calls the TP/SL
          contract makes under your standing order and allowance). That does not put every path's position rights in
          your wallet.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="Smart contract, oracle, and unaudited software risk">
        <DisclosureList
          items={[
            "Smart contracts can contain bugs that drain, lock, or misprice positions. This software has not completed an external audit as of this template, and testnet or unaudited builds must be treated as experimental. Only deposit amounts you can afford to lose entirely.",
            "Immutable contracts cannot be patched in place. Fixing a bug or changing the fee means a new deployment and address migration, which can strand integrations and confuse users into transacting with old addresses. Always confirm contract addresses from the official deployment record and your wallet screen.",
            "The TWAP oracle reads a time-weighted tick from an observation buffer. In thin or idle pools, few observations exist, the TWAP can lag the tradable price by a wide margin, and a stale TWAP can block or mis-time a trigger. Spot legs that rely on cached prices can also be stale. The TP/SL contract rechecks conditions on chain, which prevents many wrong executions but cannot create liquidity or a fair price.",
            "Anyone can interact with permissionless contracts directly, including attackers. Price manipulation, sandwich attacks, and maximal extractable value (MEV) can worsen your execution price, especially in thin pools, tight ranges, and large swaps. Slippage settings bound, but do not eliminate, this risk, and private transaction submission is only protective when the deployed configuration actually uses a private relay.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Automation and TP/SL limits">
        <DisclosureList
          items={[
            "A take-profit or stop-loss order is an instruction to sell at market once a trigger condition is met. It is not a guaranteed price, a guaranteed fill, or a guaranteed time. In fast markets the executed price can be far past your trigger, subject only to the minimum amount you set.",
            "Execution depends on a keeper submitting a transaction, on the chain accepting it, on the TWAP and spot rechecks passing, and on liquidity existing at execution. Any of those can fail. When required TWAP data is unavailable, execution is skipped.",
            "In evaluation-only configuration the keeper does not submit transactions at all. A build that labels automation as evaluation-only is telling you no unattended execution will happen, whatever older marketing copy says.",
            "The keeper can delay a valid execution, time it within your minimum-amount bound, or waste gas on attempts that revert. The keeper cannot send TP/SL proceeds to another wallet and cannot force the contract to execute an unbreached trigger, because the contract rechecks both conditions and pays only the order owner. Do not overstate either direction: bounded, but real, keeper trust remains.",
            "Auto-recenter and automated rebalancing carry the same limits plus strategy risk: a recenter executed at the wrong time realises divergence loss and pays gas and possibly a new entry fee. Intent-only screens guarantee nothing except that no transaction was submitted.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Market, token, chain, and provider risk">
        <DisclosureList
          items={[
            "Token prices can collapse, depeg, be frozen by an issuer, or become unsellable. Stablecoins can depeg. Tokenised or wrapped assets carry issuer and bridge risk on top of market risk. A pool containing a worthless or frozen token exposes you accordingly.",
            "Robinhood Chain and every other supported chain can halt, reorder, or censor transactions through its sequencer or validators, and can reorganise blocks. Low-liquidity networks make all of this worse.",
            "RPC providers, price feeds, token lists, explorers, and wallet software can fail, throttle, or return wrong or stale data. Public RPC endpoints are rate-limited and not production-grade. An interface built on bad data can present bad estimates with total confidence.",
            "The API index (pools, positions, prices, portfolio figures) is a cache over chain state. It can lag, miss events, or mislabel amounts. Verify balances, positions, and transaction outcomes on chain before making decisions.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Wallet, approval, and phishing risk">
        <DisclosureList
          items={[
            "Whoever controls your private key controls your wallet, your positions, and any receipts representing them. Protect the key, test recovery from a safe backup, and never enter a seed phrase into any website, including this one.",
            "Token approvals authorise a contract to pull tokens up to the approved limit. Approving the TP/SL contract or a router gives that contract power over the approved balance until you revoke it. Revoke stale approvals and prefer exact-amount approvals where the interface allows them.",
            "Fake interfaces and fake contract addresses are common. Confirm the site origin and contract addresses from independent official sources before signing, especially after any incident announcement.",
            "Signing is binding. A signed transaction cannot be edited or recalled once included on chain. Read the wallet screen, not just this interface window.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="Legal and tax risk is yours">
        <p>
          Using this interface may have legal and tax consequences in your jurisdiction, including rules about
          derivatives-like products, tokenised securities, sanctions, consumer protection, and the tax treatment of
          protocol fees, liquidity provision, and disposals. This template is not legal or tax advice, and the bracketed
          items reserved for counsel in the terms and privacy pages are part of the risk: until counsel approves them
          and the launch jurisdictions are settled, treat this software as experimental testnet software, not as a
          finished public product.
        </p>
      </DisclosureSection>
    </DisclosurePage>
  )
}
