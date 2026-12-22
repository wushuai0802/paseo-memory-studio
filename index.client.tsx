import {
  openExternalUrl,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { HandoffFooter } from "./client/HandoffFooter.js";
import { HandoffTimelineCard } from "./client/HandoffTimelineCard.js";
import { MemoryPanel } from "./client/MemoryPanel.js";
import { MemoryPill } from "./client/MemoryPill.js";
import { SettingsScreen } from "./client/SettingsScreen.js";
import {
  GUARD_ALERT_TIMELINE_KIND,
  GUARD_ALERT_TIMELINE_VERSION,
  GuardAlertTimelineDataSchema,
  HANDOFF_TIMELINE_KIND,
  HANDOFF_TIMELINE_VERSION,
  HandoffTimelineDataSchema,
  MEMORY_PANEL_PARAMS_SCHEMA,
  handoffExecuteRpc,
  memoryContextRpc,
} from "./shared/contracts.js";

function HiddenGuardAlertTimelineCard() {
  return null;
}
import {
  buildInjectHandoffPrompt,
  buildSaveHandoffPrompt,
  parseHandoffCommandArgs,
} from "./shared/handoff-prompt.js";

function parseSlashHandoffArgs(rawArgs: string): { mode: "refine" | "fast"; topic: string } {
  const trimmed = rawArgs.trim();
  const m = /^(fast|refine)\b(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!m) {
    return { mode: "refine", topic: trimmed };
  }
  return {
    mode: m[1].toLowerCase() === "fast" ? "fast" : "refine",
    topic: (m[2] ?? "").trim(),
  };
}

export default function contribute(client: PluginClientContext) {
  const stopPanel = client.addWorkspacePanel({
    id: "memory-studio",
    title: "Memory Studio",
    icon: "Brain",
    locations: ["workspace", "explorer"],
    minWidth: 340,
    params: MEMORY_PANEL_PARAMS_SCHEMA,
    Component: MemoryPanel,
  });

  const stopPill = client.addComposerPillItem({
    id: "memory-status",
    title: "Memory Status",
    Component: MemoryPill,
  });

  const stopFooter = client.addChatFooterItem
    ? client.addChatFooterItem({
        id: "handoff-guard",
        Component: HandoffFooter,
      })
    : () => {};

  const stopTimelineRenderer = client.addTimelineRenderer
    ? client.addTimelineRenderer({
        kind: HANDOFF_TIMELINE_KIND,
        version: HANDOFF_TIMELINE_VERSION,
        schema: HandoffTimelineDataSchema,
        Component: HandoffTimelineCard,
      })
    : () => {};

  const stopGuardAlertTimelineRenderer = client.addTimelineRenderer
    ? client.addTimelineRenderer({
        kind: GUARD_ALERT_TIMELINE_KIND,
        version: GUARD_ALERT_TIMELINE_VERSION,
        schema: GuardAlertTimelineDataSchema,
        Component: HiddenGuardAlertTimelineCard,
      })
    : () => {};

  const stopSettings = client.addSettingsScreen({
    id: "general",
    title: "Memory Studio",
    icon: "Brain",
    Component: SettingsScreen,
  });

  const stopOpenPanelCmd = client.addCommandCenterItem({
    id: "open-memory-panel",
    title: "Open Memory Studio Panel",
    icon: "Brain",
    keywords: ["memory", "handoff", "studio", "记忆", "交接"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "memory-studio", params: { tab: "search" } });
    },
  });

  const stopHandoffCmd = client.addCommandCenterItem({
    id: "execute-handoff-refine",
    title: "Relay Handoff to New Session (Refined)",
    icon: "ArrowRightLeft",
    keywords: ["handoff", "relay", "compact", "交接", "接力", "新窗"],
    context: "agent",
    async onSelect({ agent, rpc }) {
      const res = await rpc(handoffExecuteRpc, {
        sourceAgentId: agent.id,
        mode: "refine",
      });
      if (res.newAgentId && (res.stage === "completed" || res.stage === "already_handed_off")) {
        await openExternalUrl(
          `paseo://h/${encodeURIComponent(agent.hostId)}/agent/${encodeURIComponent(res.newAgentId)}`,
        );
      }
    },
  });

  const stopOpenSettingsCmd = client.addCommandCenterItem({
    id: "open-memory-settings",
    title: "Memory Studio Settings",
    icon: "SlidersHorizontal",
    keywords: ["memory", "settings", "记忆设置", "注入", "护栏"],
    context: "global",
    onSelect({ openSettings }) {
      openSettings("general");
    },
  });

  const stopQuickHandoffSlash = client.addSlashCommand({
    name: "handoff",
    description: "Hand off the current session to a fresh relay tab (/handoff fast for 0 tokens)",
    argumentHint: "[fast] [topic]",
    context: "agent",
    async onSubmit({ args, agent, rpc }) {
      const parsed = parseSlashHandoffArgs(args);
      const res = await rpc(handoffExecuteRpc, {
        sourceAgentId: agent.id,
        mode: parsed.mode,
        title: parsed.topic || undefined,
      });
      if (res.newAgentId && (res.stage === "completed" || res.stage === "already_handed_off")) {
        await openExternalUrl(
          `paseo://h/${encodeURIComponent(agent.hostId)}/agent/${encodeURIComponent(res.newAgentId)}`,
        );
      }
    },
  });

  const stopHandoffSlash = client.addSlashCommand({
    name: "memory-handoff",
    description: "Save, load, or inject workspace memory context into the current session",
    argumentHint: "[save|load|inject] [topic]",
    context: "agent",
    async onSubmit({ args, agent, rpc, paseo, workspaceLayout }) {
      const parsed = parseHandoffCommandArgs(args);

      if (parsed.action === "load") {
        workspaceLayout.open({
          panelId: "memory-studio",
          params: {
            tab: "search",
            query: parsed.topic || "handoff",
          },
        });
        return;
      }

      if (parsed.action === "inject") {
        const ctx = await rpc(memoryContextRpc, {
          cwd: agent.cwd,
          query: parsed.topic || undefined,
          limit: 5,
        });
        const prompt = buildInjectHandoffPrompt({
          scope: ctx.scope,
          summaryMarkdown: ctx.summaryMarkdown,
          topic: parsed.topic,
        });
        await paseo.agents.ref(agent.id).send(prompt, { activeTurnBehavior: "queue" });
        return;
      }

      const savePrompt = buildSaveHandoffPrompt({
        cwd: agent.cwd,
        topic: parsed.topic,
        agentProvider: agent.provider,
      });
      await paseo.agents.ref(agent.id).send(savePrompt, { activeTurnBehavior: "queue" });
    },
  });

  const stopSearchSlash = client.addSlashCommand({
    name: "memory-search",
    description: "Search across memory stores in the Memory Studio panel",
    argumentHint: "<query>",
    context: "workspace",
    onSubmit({ args, workspaceLayout }) {
      workspaceLayout.open({
        panelId: "memory-studio",
        params: {
          tab: "search",
          query: args.trim(),
        },
      });
    },
  });

  return () => {
    stopSearchSlash();
    stopHandoffSlash();
    stopQuickHandoffSlash();
    stopOpenSettingsCmd();
    stopHandoffCmd();
    stopOpenPanelCmd();
    stopSettings();
    stopGuardAlertTimelineRenderer();
    stopTimelineRenderer();
    stopFooter();
    stopPill();
    stopPanel();
  };
}
