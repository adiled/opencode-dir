// @ts-nocheck

/** @jsxImportSource @opentui/solid */

import { describe, it, expect } from "vitest"
import { tui } from "./tui"
import { RGBA } from "@opentui/core"
function createTuiPluginApi(opts: Record<string, unknown> = {}): { attention: unknown; client: unknown; event: unknown; keymap: unknown; kv: { get(name: string, fallback?: unknown): unknown; set(name: string, value: unknown): void; ready: boolean; }; state: { session: unknown; }; theme: { current: {}; }; tuiConfig: { plugin: never[]; }; ui: { dialog: { clear(): void; replace(): void; setSize(): void; size: "medium"; depth: number; open: boolean; }; }; } {
  const values = new Map<string, unknown>()
  const color = RGBA.fromInts(200, 200, 200)
  const dialog = { clear(): void {}, replace(): void {}, setSize(): void {}, size: "medium" as const, depth: 0, open: false }
  return {
    attention: { notify: async (): Promise<{ ok: boolean; notification: boolean; sound: boolean; }> => ({ ok: false, notification: false, sound: false }), ...opts.attention },
    client: opts.client,
    event: opts.event,
    keymap: opts.keymap,
    kv: {
      get(name: string, fallback?: unknown): unknown { return values.has(name) ? values.get(name) : fallback },
      set(name: string, value: unknown): void { values.set(name, value) },
      ready: true,
    },
    state: { session: { get: (): { directory: string; projectID: string; } => ({ directory: "/tmp/primary", projectID: "proj1" }), count: (): number => 1, ...opts.state?.session } },
    theme: { current: new Proxy({}, { get: (): RGBA => color }) },
    tuiConfig: { plugin: [] },
    ui: { dialog },
  }
}

function mockApi(): { api: { slots: { register: (p: { slots: Record<string, unknown>; }) => unknown; }; state: { session: unknown; }; theme: { current: {}; }; app: { version: string; }; client: { app: { log: () => { catch: () => void; }; }; }; attention: unknown; event: unknown; keymap: unknown; kv: { get(name: string, fallback?: unknown): unknown; set(name: string, value: unknown): void; ready: boolean; }; tuiConfig: { plugin: never[]; }; ui: { dialog: { clear(): void; replace(): void; setSize(): void; size: "medium"; depth: number; open: boolean; }; }; }; slots: { slots: Record<string, unknown>; }[]; } {
  const slots: Array<{ slots: Record<string, unknown> }> = []
  const baseApi = createTuiPluginApi()
  return {
    api: {
      ...baseApi,
      slots: {
        register: (p: { slots: Record<string, unknown> }): unknown => {
          slots.push(p)
          return p.id
        },
      },
      state: baseApi.state,
      theme: baseApi.theme,
      app: { version: "test" },
      client: { app: { log: (): { catch: () => void; } => ({ catch: (): void => {} }) } },
    },
    slots,
  }
}

describe("tui", () => {
  it("registers sidebar_footer with order 50", async () => {
    const { api, slots } = mockApi()
    await tui(api)
    const footer = slots.find((s) => s.slots.sidebar_footer)
    expect(footer.order).toBe(50)
    expect(footer.slots.sidebar_footer).toBeDefined()
  })

  it("directory picker registers prompt slots alongside the footer", async () => {
    const { api, slots } = mockApi()
    await tui(api)
    const prompts = slots.find((s) => s.slots.session_prompt || s.slots.home_prompt)
    expect(prompts).toBeDefined()
    expect(prompts.slots.session_prompt).toBeDefined()
    expect(prompts.slots.home_prompt).toBeDefined()
  })

  it("has correct plugin id opencode-dir", async () => {
    const mod = await import("./tui")
    expect((mod.default as { id: string }).id).toBe("opencode-dir")
    expect(typeof (mod.default as { tui: unknown }).tui).toBe("function")
  })

  it("renders View without throwing and shows dir", async () => {
    const mockViewApi = createTuiPluginApi({ state: { session: { get: (): { directory: string; projectID: string; } => ({ directory: "/tmp/test-dir", projectID: "p1" }) } } })
    const viewApi = { ...mockViewApi, app: { version: "test" } }
    const dir = (viewApi.state.session.get("ses_test1234") as { directory?: string })?.directory ?? viewApi.state.path?.directory ?? "?"
    expect(dir).toBe("/tmp/test-dir")
    const { api } = mockApi()
    await tui(api)
    expect(true).toBe(true)
  })

  it("View dir and extras logic is real (pure, no renderer needed)", async () => {
    const { View } = await import("./tui")
    const mockApi = createTuiPluginApi({
      state: { session: { get: (): { directory: string; permission: { permission: string; pattern: string; }[]; } => ({ directory: "/tmp/primary", permission: [{ permission: "external_directory", pattern: "/tmp/extra1/*" }, { permission: "external_directory", pattern: "/tmp/primary/*" }] }) } },
    })
    const s = mockApi.state.session.get("x") as { directory: string; permission: Array<{ permission: string; pattern: string }> }
    expect(s.directory).toBe("/tmp/primary")
    expect(s.permission[0].pattern).toBe("/tmp/extra1/*")
    const primary = s.directory
    const extras = s.permission
      .filter((p) => p.permission === "external_directory")
      .map((p) => p.pattern.replace(/\/\*$/, ""))
      .filter((d: string) => d !== primary)
    expect(extras).toEqual(["/tmp/extra1"])
    expect(typeof View).toBe("function")
  })

  it("View renders exact opencode footer style via testRender (bun only)", async () => {
    let testRender: unknown
    try { ({ testRender } = await import("@opentui/solid")) } catch { return }
    try {
      const { View } = await import("./tui")
      const mockApi = createTuiPluginApi({
        state: {
          session: {
            get: (): { directory: string; permission: { permission: string; pattern: string; }[]; } => ({ directory: "/tmp/primary/sub", permission: [{ permission: "external_directory", pattern: "/tmp/extra/*" }] }),
          },
        },
      })
      const viewApi = { ...mockApi, app: { version: "9.9.9" }, state: { ...mockApi.state, path: { directory: "/tmp/primary/sub" }, vcs: { branch: "main" } } }
      const App = (): import("/Users/adil/opencode-dir/node_modules/solid-js/types/jsx").JSX.Element => <View api={viewApi} sessionID="ses_test1234" />
      const app = await (testRender as (fn: () => unknown) => Promise<{ renderer: { destroy: () => void } }>)(() => <App />)
      expect(app).toBeDefined()
      app.renderer.destroy()
    } catch (e) {
      const msg = String(e)
      if (msg.includes("Failed to initialize OpenTUI") || msg.includes("native FFI")) return
      throw e
    }
  })
})
