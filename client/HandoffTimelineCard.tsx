import {
  openExternalUrl,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { HandoffTimelineData } from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import { useStudioLocale } from "./useStudioLocale.js";

export function HandoffTimelineCard({
  item,
  host,
  theme,
}: PluginTimelineItemProps<HandoffTimelineData>) {
  const locale = useStudioLocale();
  const data = item.data;
  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  const isOutgoing = data.direction === "outgoing";
  const modeLabel =
    data.mode === "refine"
      ? t(locale, "Refined Relay", "精炼接力")
      : t(locale, "Fast Extract", "零额度快切");

  return (
    <View
      style={{
        marginVertical: 4,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <Icon
            name={isOutgoing ? "ArrowRightLeft" : "GitBranch"}
            size={14}
            color={theme.colors.accent}
          />
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600", flex: 1 }}>
            {isOutgoing
              ? t(
                  locale,
                  `Handed off to Round ${data.relayRound} · ${data.peerTitle}`,
                  `已交接至第 ${data.relayRound} 轮 · ${data.peerTitle}`,
                )
              : t(
                  locale,
                  `Relayed from source · ${data.peerTitle}`,
                  `接力自来源会话 · ${data.peerTitle}`,
                )}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            void openExternalUrl(
              `paseo://h/${encodeURIComponent(host.id)}/agent/${encodeURIComponent(data.peerAgentId)}`,
            )
          }
          style={{
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
          }}
        >
          <Text style={{ color: theme.colors.accent, fontSize: sm, fontWeight: "600" }}>
            {isOutgoing
              ? t(locale, "Open New", "打开新对话")
              : t(locale, "View Source", "回看原对话")}
          </Text>
        </Pressable>
      </View>

      <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
        {`${modeLabel} · ${t(locale, "store", "记忆域")} ${data.store}${
          data.slot ? ` · ${t(locale, "slot", "槽位")} ${data.slot}` : ""
        }${data.memoryHash ? ` · #${data.memoryHash.slice(0, 8)}` : ""}`}
      </Text>
    </View>
  );
}
