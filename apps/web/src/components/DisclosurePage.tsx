import type { ReactNode } from "react"

/**
 * Shared layout for the template disclosure pages (Terms, Privacy, Risk).
 *
 * Every page renders the same counsel-review banner first. The banner is
 * part of the product copy, not a code comment: a visitor must be able to
 * see that these pages are templates that still require legal review
 * before any public mainnet launch that charges real fees.
 */
export function DisclosurePage(props: { readonly title: string; readonly lead: string; readonly children: ReactNode }) {
  return (
    <article className="mx-auto w-full max-w-3xl min-w-0 pb-10">
      <aside
        role="note"
        className="mb-8 rounded-box border border-warning/50 bg-warning/10 px-4 py-3 text-sm leading-6 text-base-content"
      >
        <p className="font-medium">Template: counsel review required before launch.</p>
        <p className="mt-1 text-base-content/80">
          This page is a draft template. It is not legal advice and it makes no legal guarantee. Qualified counsel must
          review and approve the final text, the launch jurisdictions, and the bracketed placeholders before AetherDEX
          charges real fees on mainnet.
        </p>
        <p className="mt-2 text-base-content/80">
          Current status: pre-deployment software intended for testnet evaluation. The contracts have not completed an
          external audit. Do not treat any address, configuration, or feature label in this build as a mainnet
          deployment unless the deployment record says so.
        </p>
      </aside>

      <h1 className="text-3xl font-medium tracking-tight text-base-content">{props.title}</h1>
      <p className="mt-3 text-base leading-7 text-base-content/80">{props.lead}</p>

      <div className="mt-10 space-y-10">{props.children}</div>

      <nav aria-label="Disclosures" className="mt-12 flex flex-wrap gap-x-5 gap-y-2 border-t hairline pt-5 text-sm">
        <a href="/terms" className="font-medium text-primary hover:underline">
          Terms of use
        </a>
        <a href="/privacy" className="font-medium text-primary hover:underline">
          Privacy policy
        </a>
        <a href="/risk" className="font-medium text-primary hover:underline">
          Risk disclosures
        </a>
        <span className="text-base-content/60">
          Last updated: [date to be set when counsel approves the final text]
        </span>
      </nav>
    </article>
  )
}

export function DisclosureSection(props: { readonly heading: string; readonly children: ReactNode }) {
  return (
    <section>
      <h2 className="text-xl font-medium text-base-content">{props.heading}</h2>
      <div className="mt-3 space-y-3 text-base leading-7 text-base-content/80">{props.children}</div>
    </section>
  )
}

export function DisclosureList(props: { readonly items: readonly string[] }) {
  return (
    <ul className="list-disc space-y-2 pl-5">
      {props.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  )
}
