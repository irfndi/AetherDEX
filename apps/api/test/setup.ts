/**
 * Per-file storage isolation for the shared pool worker.
 *
 * vitest.config.ts sets `isolate: false`: spawning a fresh workerd/miniflare
 * per test file (the default) leaks pool workers on this setup — after ~30
 * files started mid-run, every later worker exits unexpectedly during its
 * started state even though the file passes alone. Reusing one worker per
 * pool slot avoids the leak, but storage then persists across files on that
 * worker, so this `beforeAll` (registered from setupFiles, therefore runs
 * before each file's own hooks) restores the fresh-storage semantics the
 * suite was written against: no tables, no KV/R2 objects, no Durable Object
 * instances or data.
 */
import { abortAllDurableObjects, env, reset } from "cloudflare:test"
import { beforeAll } from "vitest"

async function clearDatabase(): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  ).all<{ name: string }>()
  const tables = results.map((row) => row.name)
  // D1 enforces foreign keys per statement, so a parent table can only be
  // emptied once referencing rows are gone. Repeated passes empty at least
  // the current leaf tables each round, so this terminates for any acyclic
  // FK graph; with every table empty, the drops below cannot trip FK checks.
  const remaining = new Set(tables)
  while (remaining.size > 0) {
    let progressed = false
    for (const table of [...remaining]) {
      try {
        await env.DB.prepare(`DELETE FROM "${table}"`).run()
        remaining.delete(table)
        progressed = true
      } catch (err) {
        // A table a previous file dropped (e.g. pools.test drops `pools` to
        // force a DB failure) can still appear in sqlite_master from a stale
        // D1 schema cache; treat it as already gone.
        if (/no such table/i.test(String(err))) {
          remaining.delete(table)
          progressed = true
        } else if (!/foreign key/i.test(String(err))) {
          throw err
        }
      }
    }
    if (!progressed) break
  }
  for (const table of tables) {
    await env.DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run()
  }
}

async function clearCache(): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await env.CACHE.list({ cursor })
    if (page.keys.length > 0) {
      await Promise.all(page.keys.map((key) => env.CACHE.delete(key.name)))
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
}

async function clearStorage(): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await env.STORAGE.list({ cursor })
    if (page.objects.length > 0) {
      await env.STORAGE.delete(page.objects.map((object) => object.key))
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor !== undefined)
}

beforeAll(async () => {
  await abortAllDurableObjects()
  await reset()
  await clearDatabase()
  await clearCache()
  await clearStorage()
  console.log("Worker test setup running")
})
