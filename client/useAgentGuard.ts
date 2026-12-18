import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  type AgentGuardStatus,
  guardStatusRpc,
  guardSubscribe,
} from "../shared/contracts.js";

/**
 * Subscribes to live Context Guard updates for a mounted agent view (requires non-empty agentId).
 */
export function useAgentGuard(agentId: string) {
  const [liveStatus, setLiveStatus] = useState<AgentGuardStatus | null>(null);
  const callStatus = useRpc(guardStatusRpc);

  const query = useQuery({
    queryKey: ["memory-studio", "guard-status", agentId],
    queryFn: () => callStatus({ agentId, refresh: false }),
    enabled: Boolean(agentId),
    staleTime: 20_000,
  });

  useSubscription(guardSubscribe, { agentId }, (event) => {
    setLiveStatus(event);
  });

  const status =
    liveStatus && liveStatus.agentId === agentId ? liveStatus : (query.data ?? null);

  async function refresh() {
    const fresh = await callStatus({ agentId, refresh: true });
    setLiveStatus(fresh);
    return fresh;
  }

  return {
    status,
    isLoading: query.isLoading,
    refresh,
  };
}
