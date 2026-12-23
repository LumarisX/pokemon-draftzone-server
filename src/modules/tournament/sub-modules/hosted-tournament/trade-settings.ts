export const TRADE_APPROVERS = ["organizers", "coaches"] as const;
export type TradeApprover = (typeof TRADE_APPROVERS)[number];

export type TradeSettings = {
  teams: boolean;
  freeAgents: boolean;
  approvedBy: TradeApprover;
};

export function tradeSettingsOf(
  stored: Partial<TradeSettings> | null | undefined,
): TradeSettings {
  return {
    teams: stored?.teams !== false,
    freeAgents: stored?.freeAgents !== false,
    approvedBy: stored?.approvedBy ?? "organizers",
  };
}
