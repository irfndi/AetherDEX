import { QueryClientProvider } from "@tanstack/react-query"
import { createRouter, RouterProvider } from "@tanstack/react-router"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { applyStoredTheme } from "./lib/theme"
import { queryClient } from "./query-client"
import { routeTree } from "./routeTree.gen"
import { AppKitProvider } from "./wagmi"
import "./index.css"

// Set <html data-theme> from localStorage before React mounts to avoid a flash
// of the default theme on reload.
applyStoredTheme()

const router = createRouter({ routeTree })

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

const rootEl = document.getElementById("root")
if (!rootEl) throw new Error("Root element not found")

// MotionConfig lives in the swap route (the only motion consumer), wrapped
// around its LazyMotion boundary, so framer-motion stays out of this entry
// chunk entirely.
createRoot(rootEl).render(
  <StrictMode>
    <AppKitProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppKitProvider>
  </StrictMode>,
)
