import { HostedTournament } from "./hosted-tournament.domain";
import { SignUpDto } from "./hosted-tournament.dto";
import { SubmittedAnswer } from "./signup-questions";

export const TOURNAMENT_EVENTS = {
  applicationSubmitted: "tournament.application.submitted",
  coachSeated: "tournament.coach.seated",
  teamsDropped: "tournament.teams.dropped",
} as const;

export type TeamsDroppedEvent = {
  leagueSlug: string;
  tournamentSlug: string;
  poolIds: string[];
};

export type ApplicationSubmittedEvent = {
  tournament: HostedTournament;
  signUp: SignUpDto & {
    name: string;
    teamName: string;
    discordName?: string;
    discordId?: string;
  };
  answers: SubmittedAnswer[];
};

export type CoachSeatedEvent = {
  tournament: HostedTournament;
  discordId?: string;
};
