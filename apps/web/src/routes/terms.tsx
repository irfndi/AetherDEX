import { createFileRoute } from "@tanstack/react-router"
import { DisclosureList, DisclosurePage, DisclosureSection } from "../components/DisclosurePage"

export const Route = createFileRoute("/terms")({
  component: TermsPage,
})

export function TermsPage() {
  return (
    <DisclosurePage
      title="Terms of use"
      lead="These template terms describe the AetherDEX web interface. They distinguish the interface we operate from the Uniswap protocols and AetherDEX contracts your wallet interacts with. Read the fee, custody, and automation sections before you sign any transaction."
    >
      <DisclosureSection heading="1. The interface and the protocols are different things">
        <p>
          This website is an interface. It builds candidate transactions, asks your wallet to sign them, and reads
          public chain and API data so you can review those transactions. The interface does not execute swaps or
          deposits by itself. Execution happens only when a transaction you signed is included on chain.
        </p>
        <p>
          Uniswap pools, positions, and related contracts follow their own deployed code and terms. AetherDEX routing
          contracts (for the v4 router and the v3 zap path) follow the code deployed at the addresses shown in the
          deployment record for that network. If interface copy and deployed contract code disagree, the contract code
          and the transaction your wallet signs are what will happen. Report any mismatch through the contact channel in
          section 12 [counsel to insert the security contact] and do not sign until you understand the transaction.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="2. Eligibility and prohibited use">
        <p>
          [Counsel to complete before launch: the jurisdictions where the interface may be offered, any age requirement,
          and any residence or citizenship restrictions.] You are responsible for checking that using this interface is
          lawful where you are. Do not use the interface from a jurisdiction where it is not permitted, or to evade
          sanctions, export controls, anti-money-laundering rules, or tax duties.
        </p>
        <p>
          You must not use the interface to facilitate illicit activity, to access stolen assets, or in a way that harms
          the service, other users, or third-party providers. [Counsel to decide and insert: whether the interface
          screens wallet addresses or IP addresses against sanctions lists, and what happens when a match occurs. Until
          that decision is implemented and disclosed here, this template makes no screening claim.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="3. Non-custodial, with path-dependent custody">
        <p>
          AetherDEX does not ask for your seed phrase or private key, and no transaction leaves your wallet without your
          signature. That statement is not the whole custody picture. Where your position rights live depends on the
          deposit path, and the paths differ:
        </p>
        <DisclosureList
          items={[
            "Deposits routed through the AetherDEX v4 router: the router contract is the owner of the PoolManager position, and the router records which wallet the position belongs to in its own ledger. You hold a ledger claim against that contract, not a transferable Uniswap position NFT. Exit depends on that contract working and on the ledger matching your wallet address.",
            "Deposits routed through the AetherV3ZapExecutor: the position is minted through Uniswap's canonical v3 position manager directly to the zap caller, so the v3 position NFT sits in the caller's wallet. That path is non-custodial in the ordinary sense, subject to the zap contract passing and settling correctly in the same transaction.",
            "Positions created through AetherPositionManager (where that path is offered): the position manager holds the PoolManager position and issues an ERC721 receipt token to the recipient. Transferring the receipt token transfers the claim on the position. Treat the receipt token like the position itself.",
            "Deposits you make directly through Uniswap's own interface or contracts bypass AetherDEX entirely. AetherDEX terms, fees, and copy do not govern that path, and your position NFT or claim follows Uniswap's contracts.",
          ]}
        />
        <p>
          Check which path a confirmation screen uses before you sign. If a screen does not name the path, ask through
          the contact channel instead of assuming you will receive a Uniswap NFT in your wallet.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="4. Fees">
        <p>
          AetherDEX charges one protocol fee: an entry fee of 0.1% (10 basis points) on deposits routed through the
          AetherDEX router for Uniswap v4 and through the v3 zap executor. The rate is a constant in the deployed
          contracts with no administrator setter, and the fee goes directly to the treasury address baked into those
          contracts at deployment. The interface and API never hold or spend that treasury.
        </p>
        <DisclosureList
          items={[
            "Base: the fee is calculated on the gross amount the deposit contract pulls from your wallet, before the swap and mint inside that same transaction. The remainder after the fee funds the position, and any refund of unused amounts is also net of the fee.",
            "Arithmetic: the fee is the gross amount multiplied by 10 and divided by 10,000, rounded down to whole base units. Very small gross amounts can round to a zero fee.",
            "Swaps: AetherDEX charges no protocol fee on swaps you build through this interface. Uniswap pool fees still apply to swaps. Pool swap fees accrue to liquidity providers under the pool's rules; they are not paid to AetherDEX as a protocol fee.",
            "No AetherDEX protocol fee applies to removing liquidity, creating a pool, or executing a TP/SL order. A rebalance that re-mints through a charged deposit path is a new deposit for fee purposes. Read the fee line on the confirmation screen for the path you are about to sign.",
            "Gas and network fees are separate. You pay the chain's transaction fees to validators or sequencers, and token approvals may cost extra transactions. AetherDEX does not set those fees.",
            "Deposits made directly through Uniswap's own interface or contracts do not pay the AetherDEX entry fee, because no AetherDEX contract is in that path. The entry fee therefore prices the convenience of the AetherDEX routing paths, not access to Uniswap itself.",
          ]}
        />
        <p>
          Because the rate is immutable in deployed contracts, changing it means deploying new contracts and migrating
          configuration. Interface copy that states a different rate is a bug to report, not a price you can rely on.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="5. Automation, TP/SL, recenter, and TWAP limits">
        <p>
          Take-profit and stop-loss features are market exit instructions, not price guarantees. A trigger is evaluated
          from market data (spot price and a time-weighted average price, or TWAP, read from the AetherHook observation
          buffer where that oracle is wired), and the TP/SL contract rechecks market conditions on chain before it moves
          tokens. Proceeds go to the order owner and must meet the minimum amount you set. Read the risk disclosures
          page for what can still go wrong.
        </p>
        <DisclosureList
          items={[
            "A keeper signs or submits execution transactions only when the deployment configuration enables submission. In evaluation-only configuration the keeper observes and evaluates but sends nothing. Feature labels and status text in the interface must say which mode is live; do not rely on automation marketing copy.",
            "The keeper key cannot redirect TP/SL proceeds to someone else and cannot force an execution the contract rejects, because the contract rechecks the trigger and pays only the order owner. The keeper can still delay execution, waste gas on reverting attempts, or fail to act, and timing is keeper-controlled within your minimum-amount bound.",
            "TWAP readings can be unavailable, stale, or based on little trading history. When the required reading is unavailable, execution is skipped rather than guessed. Idle pools can produce TWAP values that lag the tradable price by a wide margin.",
            "Auto-recenter and one-click rebalance may be intent-only or unavailable in a given build. An intent screen that states no transaction will be submitted means exactly that.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="6. No investment advice and no return promises">
        <p>
          Nothing in this interface is investment, financial, tax, or legal advice. AetherDEX shows pool data, ranges,
          fee tiers, and estimates so you can decide for yourself. It does not promise any annual percentage rate (APR),
          yield, profit, or liquidity outcome for any pool, range, or strategy, and past pool fees do not predict future
          fees. Concentrated liquidity can lose money: impermanent loss and loss-versus-rebalancing effects can exceed
          the fees a position earns, and a position outside its range earns no pool fees while its token mix keeps
          changing with price.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="7. Testnet and unaudited status">
        <p>
          This software is pre-deployment. Builds may target testnet networks, where ETH and tokens have no mainnet
          value, or may have no contracts deployed at all. The contracts have not completed an external audit as of this
          template. Audits, when they happen, reduce risk; they do not remove it, and an audit covers only the exact
          code and commit it scoped. [At launch, insert: the audit firm, report link, commit hash, and scope, or state
          plainly that no audit has been completed.] Only use amounts you can afford to lose entirely.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="8. Your wallet, approvals, and signatures">
        <DisclosureList
          items={[
            "Verify the network, contract address, token addresses, amounts, price range, slippage or minimum received, and deadline in your wallet before you sign. The interface estimate is not the transaction.",
            "Token approvals let a contract pull tokens up to the approved amount. Approve only what a transaction needs, and revoke allowances you no longer use. TP/SL orders rely on a standing allowance to the TP/SL contract; cancelling the order and revoking the allowance are separate acts.",
            "Losing your private key or seed phrase loses access to your wallet and positions. AetherDEX cannot recover them.",
            "The AetherDEX API indexes and caches chain data for display. Chain state is the source of truth. API data can be stale, incomplete, or wrong; verify material figures on chain or through a block explorer before acting.",
          ]}
        />
      </DisclosureSection>

      <DisclosureSection heading="9. Third-party providers">
        <p>
          The interface depends on third parties it does not control: the chain and its sequencer or validators, RPC
          providers, price and token-list providers, wallet software, and block explorers. Any of them can throttle,
          fail, or return wrong data. Public RPC endpoints are rate-limited and are not a production dependency we
          recommend. [Counsel to confirm the final provider list against the privacy policy before launch.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="10. Changes to these terms and to fees">
        <p>
          We may update this interface and these template terms as the product changes. [Counsel to insert: how material
          changes are announced and when they take effect.] On-chain, the entry fee rate and treasury in deployed
          charging contracts cannot be changed by an administrator; a rate change requires a new deployment and new
          addresses, which the interface would have to surface explicitly.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="11. Disclaimers and liability">
        <p>
          The interface is provided as-is, without warranties of any kind, to the maximum extent the law allows.
          [Counsel to complete before launch: limitation of liability, indemnity, dispute resolution, arbitration or
          court forum, class-action posture, governing law, severability, and assignment. No clause in this template is
          approved text.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="12. Contact">
        <p>
          [Counsel/operator to insert before launch: the legal operator name and contact address for these terms, and a
          separate security contact for vulnerability reports. Until those are filled in, this section is a placeholder
          and provides no contact channel.]
        </p>
      </DisclosureSection>
    </DisclosurePage>
  )
}
