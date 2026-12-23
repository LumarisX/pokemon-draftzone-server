import { TournamentTradeEntity } from "@modules/tournament/sub-modules/hosted-tournament/hosted-tournament.schema";

export const SEASON_EVENTS = {
  resultApproved: "tournament.result.approved",
  tradeApproved: "tournament.trade.approved",
  roundStarted: "tournament.round.started",
} as const;

export type ResultApprovedEvent = {
  tournamentId: string;
  matchupSlug: string;
  corrected: boolean;
};

export type TradeApprovedEvent = {
  tournamentId: string;
  trade: Pick<TournamentTradeEntity, "side1" | "side2">;
  roundIndex: number;
};

export type RoundStartedEvent = {
  tournamentId: string;
  roundId: string;
};
