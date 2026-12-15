import { createFileRoute } from "@tanstack/react-router"
import { DisclosureList, DisclosurePage, DisclosureSection } from "../components/DisclosurePage"

export const Route = createFileRoute("/privacy")({
  component: PrivacyPage,
})

export function PrivacyPage() {
  return (
    <DisclosurePage
      title="Privacy policy"
      lead="This template privacy policy lists what the AetherDEX interface and API process when you use them, who processes it for us, and what we cannot delete. Counsel must approve the lawful bases, retention periods, and rights handling for each launch jurisdiction before this template ships as a final policy."
    >
      <DisclosureSection heading="1. Wallet addresses are public, and they can identify you">
        <p>
          A wallet address you connect, and every transaction that address signs, are public on chain forever. Anyone
          can link that address to the interface requests, orders, and positions associated with it. Treat your wallet
          address as a persistent pseudonymous identifier, not as anonymous. Data written to a blockchain cannot be
          deleted by AetherDEX or by anyone else.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="2. Data the interface processes in your browser">
        <DisclosureList
          items={[
            "Wallet connection state managed by wagmi in local storage, so the app can remember which connector and chain you used.",
            "A sign-in-with-Ethereum (SIWE) session token and its expiry in session storage. Session storage is per tab and is cleared when the tab closes. The server issues a nonce and verifies your signature; [counsel to confirm and state the final retention rule for sign-in messages and signatures].",
            "Your interface theme preference in local storage.",
            "Form inputs such as token choices, amounts, ranges, and slippage settings, held in page state while you use the form.",
          ]}
        />
        <p>
          This web build contains no product analytics software-development kit in its source at the time of this
          template. If a deployment adds analytics, the final policy must name it before launch. Hosting and
          content-delivery logs described in section 4 still apply.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="3. Data sent to the AetherDEX API">
        <DisclosureList
          items={[
            "Read requests: pool, token, price, position, and order lookups, including the wallet address or pool identifier you queried and the time of the request.",
            "Sign-in requests: the SIWE message fields (domain, address, chain, nonce, issued-at time, and URI) and the verification result your wallet signature produces.",
            "Write requests you choose to make: recording a swap or position reference, creating or cancelling a TP/SL order record, and any alert or policy preferences a deployed build offers. These payloads can include token addresses, amounts, ranges, deadlines, and on-chain order identifiers.",
            "Transaction hashes you submit or that the interface records after you sign, used to reconcile the API index with chain state.",
          ]}
        />
        <p>
          Never enter a seed phrase or private key into this interface or the API. We will never ask for either. The API
          must never log private keys, keeper signing material, authorization headers, or SIWE signatures, and
          structured logs follow that rule by convention. If you paste a secret into a form field by mistake, treat the
          wallet as compromised and move funds from a fresh wallet.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="4. Logs, hosting, and network data">
        <p>
          Requests to the API and the static site pass through Cloudflare. As with any hosted service, edge and
          application logs can include your IP address, user agent, requested path, response status, and timing.
          Application request logs record method, path, status, and duration. Workers observability is enabled in the
          current configuration, so request traces and structured log lines are retained by the platform according to
          its settings. [Counsel/operator to insert before launch: the actual log retention periods for edge logs,
          Workers Logs, and application logs, and the sampling rate in production.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="5. Who processes data for us">
        <DisclosureList
          items={[
            "Cloudflare: hosting for the web interface and the API (Workers, Pages, D1, KV, R2, Durable Objects, and queues).",
            "RPC providers: chain reads and transaction submission endpoints your requests trigger, including any provider endpoint configured for the deployed network. Robinhood Chain public RPCs are rate-limited and not recommended for production; the deployment record must name the provider actually used.",
            "Price and token-list providers: the Uniswap default token list and any price feeds the deployed API configures (for example CoinGecko or DexScreener endpoints). Queries to these providers can include token identifiers and, depending on the provider, request network data.",
            "Wallet connection services: if WalletConnect or Reown AppKit is configured with a project identifier in a deployment, wallet pairing metadata passes through that service. The current build mounts WalletConnect only when a project identifier is configured.",
            "Block explorers: if you follow an explorer link, that explorer receives the address, pool, or transaction identifier in the link URL. AetherDEX does not control explorer logging.",
          ]}
        />
        <p>
          [Counsel to complete before launch: the controller/processor role of each provider, data-processing terms, and
          any international transfer mechanism.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="6. Why we process data, and [counsel to state the lawful bases]">
        <p>
          We process the data above to operate the interface (connect a wallet, verify sign-in, fetch pools and prices),
          to record and reconcile the orders and positions you ask us to track, to run the keeper and indexer, to secure
          the service against abuse, and to meet legal duties. [Counsel to insert the lawful basis claimed for each
          purpose in each jurisdiction, including any consent flow for storage access, and to confirm whether wallet
          addresses and IP addresses are treated as personal data in the launch jurisdictions.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="7. Retention and deletion">
        <DisclosureList
          items={[
            "Browser storage lasts until you clear it or the tab closes (session storage). Clearing site data removes the sign-in token and wallet connection state from this browser.",
            "Off-chain API records (orders, recorded positions, request logs) are retained for [counsel/operator to set: period per record type].",
            "On-chain transactions, position ownership, and order records on chain cannot be deleted by anyone, including us.",
            "Backups and exports, if configured for a deployment, retain copies until their rotation period ends. [Operator to insert the backup retention period at launch.]",
          ]}
        />
        <p>
          To request access to or deletion of your off-chain records, use the contact channel in section 10. We can
          delete or anonymise API records that identify your wallet address, subject to legal retention duties. We
          cannot delete chain data, and deleting API records does not remove your on-chain history.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="8. Security measures in this template">
        <DisclosureList
          items={[
            "Secrets such as the keeper signing key are set as platform secrets, never committed to the repository and never sent to the browser.",
            "The API serves security headers including a restrictive content security policy and transport security, and the interface is served over HTTPS in production deployments.",
            "Sign-in uses a per-session nonce bound to the domain, chain, and address in the signed message.",
          ]}
        />
        <p>
          No measure makes the interface or the contracts invulnerable. Report suspected vulnerabilities through the
          security contact in section 10 [operator to insert] instead of exploiting them.
        </p>
      </DisclosureSection>

      <DisclosureSection heading="9. Children and jurisdiction-specific rights">
        <p>
          [Counsel to complete before launch: the minimum age for the interface, and how residents of jurisdictions with
          statutory privacy rights (for example the EU/UK, California, and other US states) can exercise access,
          correction, deletion, portability, and objection rights, which response times apply, and which rights cannot
          apply to on-chain data.]
        </p>
      </DisclosureSection>

      <DisclosureSection heading="10. Contact and changes">
        <p>
          Privacy contact: [operator to insert the legal operator name and a monitored contact address before launch].
          We will update this policy when data practices change, [counsel to insert: how material changes are
          announced]. The bracketed placeholders in this template are intentional. A page with placeholders still
          showing is not a final privacy policy.
        </p>
      </DisclosureSection>
    </DisclosurePage>
  )
}
