/** @jsxImportSource @opentui/solid */

// @ts-nocheck
import type {
  TuiPlugin,
  TuiPluginApi,
  TuiPluginModule,
} from "@opencode-ai/plugin/tui";
import { createMemo } from "solid-js";
import * as path from "node:path";
import { pickerView } from "./tui.picker.js";

function abbreviateHome(input: string, home: string): string {
  if (!home) return input;
  const relative = path.relative(home, input);
  if (relative === "") return "~";
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  )
    return input;
  return "~" + path.sep + relative;
}

export function View(props: { api: TuiPluginApi; sessionID: string }): import("/Users/adil/opencode-dir/node_modules/solid-js/types/jsx").JSX.Element {
  const theme = (): import("/Users/adil/opencode-dir/node_modules/@opencode-ai/plugin/dist/tui").TuiThemeCurrent => props.api.theme.current;
  const home = (process.env.HOME || "") as string;
  const pathInfo = createMemo(() => {
    const s = props.api.state.session.get(props.sessionID) as unknown as Record<string, unknown>;
    const dir = (s?.directory as string) || props.api.state.path.directory || "?";
    const out = abbreviateHome(dir, home);
    const rawBranch =
      s?.directory === props.api.state.path.directory
        ? (props.api.state.vcs as unknown as Record<string, unknown>)?.branch
        : undefined;
    const branch = typeof rawBranch === "string" && rawBranch.length > 0 ? rawBranch : undefined;
    const text = branch ? out + ":" + branch : out;
    const parts = text.split("/");
    return {
      parent: parts.slice(0, -1).join("/"),
      name: parts.at(-1) ?? "",
      dir,
    };
  });
  const extras = createMemo(() => {
    const s = props.api.state.session.get(props.sessionID) as unknown as Record<string, unknown>;
    const perms = (s?.permission ?? s?.permissions ?? []) as Array<{ permission?: string; action?: string; pattern?: string; resource?: string }>;
    const primary = pathInfo().dir;
    const list = perms
      .filter(
        (p) =>
          p?.permission === "external_directory" ||
          p?.action === "external_directory",
      )
      .map((p) => (p.pattern ?? p.resource ?? "") as string)
      .map((d: string) => d.replace(/\/\*$/, ""))
      .filter((d: string) => d && d !== primary)
      .map((d: string) => abbreviateHome(d, home));
    return list;
  });
  return (
    <box gap={1}>
      <text fg={theme().textMuted} visible={extras().length > 0}>
        +{String(extras().length)} add-dir: {extras().join(", ")}
      </text>
      <text>
        <span style={{ fg: theme().textMuted }}>{pathInfo().parent}/</span>
        <span style={{ fg: theme().text }}>{pathInfo().name}</span>
      </text>
      <text fg={theme().textMuted}>
        <span style={{ fg: theme().success }}>•</span> <b>Open</b>
        <span style={{ fg: theme().text }}>
          <b>Code</b>
        </span>{" "}
        {` ${props.api.app.version}`}
      </text>
    </box>
  );
}

export const tui: TuiPlugin = async (api): ReturnType<TuiPlugin> => {
  pickerView(api);
  api.slots.register({
    id: "opencode-dir-footer",
    order: 50,
    slots: {
      sidebar_footer(_ctx, props): unknown {
        try {
          return <View api={api} sessionID={props.session_id} />;
        } catch (e) {
          return (
            <box>
              <text fg={api.theme.current.error}>
                ERR footer {String(e).slice(0, 60)}
              </text>
            </box>
          ) as unknown as unknown;
        }
      },
    },
  });
};

export function DirectoryView(props: { context: Record<string, never>; sessionID: string }): import("/Users/adil/opencode-dir/node_modules/solid-js/types/jsx").JSX.Element {
  const context = props.context;
  const home = (process.env.HOME || "") as string;
  const session = createMemo(() => context.data.session.get(props.sessionID));
  const locationDefault = (): unknown => context.data.location.default();
  const pathInfo = createMemo(() => {
    const info = session();
    const dir =
      (info?.location?.directory as string) ||
      (locationDefault()?.directory as string) ||
      "?";
    const branch =
      dir === locationDefault()?.directory
        ? context.data.location.vcs.info()?.branch?.current
        : undefined;
    const text = abbreviateHome(dir, home) + (branch ? ":" + branch : "");
    const parts = text.split("/");
    return { parent: parts.slice(0, -1).join("/"), name: parts.at(-1) ?? "" };
  });
  const grants = createMemo(() => {
    const info = session();
    const perms = ((info?.permissions ?? info?.permission ?? []) as Array<
      Record<string, string>
    >);
    const primary =
      (info?.location?.directory as string) || (locationDefault()?.directory as string);
    return perms
      .filter(
        (p) => (p.permission ?? p.action) === "external_directory",
      )
      .map((p) => (p.pattern ?? p.resource ?? "").replace(/\/\*$/, ""))
      .filter((d) => d && d !== primary)
      .map((d) => abbreviateHome(d, home));
  });
  const extras = grants;
  const muted = (): unknown => context.theme.text.muted;
  const base = (): unknown => context.theme.text.base;
  return (
    <box gap={1}>
      <text fg={muted()} visible={extras().length > 0}>
        +{String(extras().length)} add-dir: {extras().join(", ")}
      </text>
      <text>
        <span style={{ fg: muted() }}>{pathInfo().parent}/</span>
        <span style={{ fg: base() }}>{pathInfo().name}</span>
      </text>
    </box>
  );
}

const V2Setup = async (context: Record<string, never>): Promise<() => void> => {
  const disposers: Array<() => void> = [];
  try {
    disposers.push(
      (
        context as unknown as {
          ui: { slot: (claim: Record<string, unknown>) => () => void }
        }
      ).ui.slot({
        append: "sidebar.footer",
        render: (props: Record<string, never>): import("/Users/adil/opencode-dir/node_modules/solid-js/types/jsx").JSX.Element => (
          <DirectoryView context={context} sessionID={props.sessionID} />
        ),
      }),
    );
  } catch (e) {
    void e;
  }
  const data = (context as unknown as { data?: { listen?: (handler: (event: unknown) => void) => () => void } }).data;
  if (typeof data?.listen === "function") {
    try {
      disposers.push(
        data.listen((event: unknown) => {
          const details = (event as { details?: { type?: string; data?: unknown } } | undefined)?.details;
          if (!details || details.type !== "rpc.opencode-dir.toast") return;
          const payload = (details.data ?? {}) as {
            title?: string;
            message?: string;
            variant?: string;
            duration?: number;
          };
          if (!payload.message) return;
          (
            context as unknown as {
              ui: { toast: { show: (input: Record<string, unknown>) => void } }
            }
          ).ui.toast.show({
            title: payload.title,
            message: payload.message,
            variant: payload.variant,
            duration: payload.duration,
          });
        }),
      );
    } catch (e) {
      void e;
    }
  }
  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {}
    }
  };
};

const plugin: TuiPluginModule & { id: string } & { setup?: unknown } = {
  id: "opencode-dir",
  tui,
  setup: V2Setup,
} as unknown as TuiPluginModule

export default plugin
