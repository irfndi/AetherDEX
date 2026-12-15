# Legal questions tracker

Status: open questions for qualified counsel. Nothing in this file is legal advice, and no item is answered here.
The template disclosure pages (`/terms`, `/privacy`, `/risk`) must not ship as final text until the items marked
**launch blocking** are answered for each launch jurisdiction and the bracketed placeholders in those pages are
replaced. Record the answer, the reviewing counsel or firm, the jurisdictions covered, and the date in the
deployment manifest; privileged advice itself stays off-repo.

Base for the fee and custody facts below: `docs/research/revenue-trust.md` and `docs/research/next-steps.md`
(§3.4, §3.7, gates G1 to G8 in §4.1).

## Launch-blocking questions

- [ ] **Money transmission / money services.** Does operating the interface plus the off-chain keeper plus the
      0.1% entry fee (value moving from user wallets into pool/TPSL contracts and to a treasury) make the operator a
      money transmitter under US federal law (FinCEN guidance FIN-2013-G001, consolidated FIN-2019-G001) or any state
      licensing regime? What does the answer depend on: custody path, keeper signing, fee collection, or geography?
- [ ] **Securities and commodities.** Do the interface, the keeper, TP/SL, rebalancing, or listing/pooling of
      particular assets (including tokenised-stock pools on Robinhood Chain) implicate broker-dealer, exchange,
      clearing, or derivatives rules? Which assets or activities must be excluded or gated per jurisdiction? Do not
      treat "no native token" as an answer to this question.
- [ ] **Sanctions.** Must the interface screen wallet addresses, IP addresses, or geolocation against sanctions
      lists (OFAC and equivalents)? If screening launches, what is the false-positive, blocking, and redress process,
      and how is it disclosed in the terms? If counsel advises no screening at launch, record that waiver explicitly.
- [ ] **Consumer protection and marketing claims.** Are the fee display, path-dependent custody disclosures, the
      TP/SL and TWAP limitation disclosures, and the removal of any APR/return marketing adequate in each launch
      jurisdiction? Which claims ("non-custodial", "privately", "autonomous") must be qualified or removed until the
      underlying feature is live in the configuration users actually run?
- [ ] **Privacy.** Are wallet addresses and IP addresses personal data in each launch jurisdiction (GDPR, UK GDPR,
      CCPA/CPRA and other US state laws)? Confirm controller/processor roles for Cloudflare, RPC providers, price and
      token-list providers, and WalletConnect/Reown; the lawful basis for each processing purpose; retention periods
      for API records, edge logs, and Workers Logs; the deletion procedure for off-chain records; what cannot be
      deleted on-chain, and how that limit is disclosed; cookie and local/session storage consent posture; and
      international transfer mechanisms.

## Disclosure approvals

- [ ] Approve the final Terms of Use: operator identity and contact, eligibility and geography, prohibited use,
      interface-versus-protocol distinction, fee schedule (0.1% entry fee on the router and v3 zap paths, gross base,
      refunds net of fee, zero protocol fee on swaps with pool fees to LPs, rebalance-through-a-charged-path rule),
      assumption of risk, limitation of liability, indemnity, dispute resolution and arbitration posture, governing
      law, and how material changes are announced.
- [ ] Approve the final Privacy Policy: record inventory in `apps/web/src/routes/privacy.tsx` against the deployed
      build, including whether any analytics is added, Workers Logs sampling and retention in production, and the
      backup retention period.
- [ ] Approve the Risk Disclosures page, including the custody table (v4 router ledger claim versus v3 zap NFT
      minted to the wallet versus position-manager receipt token versus direct Uniswap), structured fee illustrations
      labelled as illustrations, and the unaudited/pre-deployment status statement.
- [ ] State the audit status honestly at launch: auditor, scope, commit hash, and report link if an audit has
      completed, or a plain "has not completed an external audit" statement if it has not. Confirm no page, badge, or
      marketing surface claims an audit, APR, or yield that evidence does not support.
- [ ] Decide and record the fee-coverage decision before the immutable deploy (owner decision, next-steps §4.2):
      which deposit paths charge the 0.1% entry fee, whether rebalance through a charged path charges again, and
      whether pool-creation first liquidity is charged or deliberately exempt. The terms fee section must match the
      deployed contracts exactly.
- [ ] Decide and record the custody-path decision (next-steps §2.3): migrate the web flow to a receipt-NFT or
      canonical-NFT path, or keep the v4 router ledger and carry the path-accurate disclosure permanently.

## Tax and accounting

- [ ] Protocol-fee income recognition, treasury accounting, and any withholding or reporting touching fee flows,
      per jurisdiction. Confirm the treasury multisig signing and record-keeping procedure supports the accounting
      treatment chosen.

## Operations counsel items

- [ ] Security contact and vulnerability disclosure: confirm the public security contact, safe-harbor scope, and
      response expectations before launch; confirm whether a bug bounty launches at mainnet or later.
- [ ] Trademark and branding: confirm interface naming and copy do not imply Uniswap sponsorship, and follow
      Uniswap fork/branding guidance.
- [ ] Domain and origin: confirm the canonical production origin (the web Pages custom domain, the API CORS
      allowlist, and SIWE domain/URI must agree) before the guard script can pass its HTTPS checks.
- [ ] Incident communications: approve who can post user-facing incident notices and in-app banners, and what
      must never be promised during an incident (for example, guaranteed recovery of locked router-ledger positions).
