import { TransactionRunner } from "@core/database/transaction-runner";
import { PDZError } from "@core/pdz-error";
import { ErrorCodes } from "@core/pdz-error-codes";
import { DraftRepository } from "@modules/draft/draft.repository";
import { LeagueMatchupRepository } from "@modules/matchup/sub-modules/league-matchup/league-matchup.repository";
import { PreseasonService } from "@modules/power-ranking/preseason.service";
import { StageRepository } from "@modules/stage/stage.repository";
import { TeamRepository } from "@modules/team/team.repository";
import { TournamentApplicationRepository } from "@modules/tournament-application/tournament-application.repository";
import { TournamentLogWriter } from "@modules/tournament-log/tournament-log.writer";
import {
  assertAllowed,
  PHASE_LABELS,
  PhaseTransition,
  TRANSITION_TARGET,
} from "@modules/tournament/tournament-phase";
import { Injectable } from "@nestjs/common";
import { HostedTournament } from "./hosted-tournament.domain";
import { HostedTournamentRepository } from "./hosted-tournament.repository";
import { TournamentVisibility } from "./hosted-tournament.schema";
import {
  computeTournamentOutcomes,
  findUnresolvedMatchups,
} from "./tournament-outcomes";

const TRANSITION_SUMMARY: Record<PhaseTransition, string> = {
  "open-signups": "Opened sign-ups",
  "return-to-setup": "Returned to setup",
  "lock-roster": "Locked the roster",
  "unlock-roster": "Unlocked the roster",
  complete: "Completed the tournament",
};

const ALL_APPLICATION_STATUSES = [
  "pending",
  "waitlisted",
  "approved",
  "denied",
] as const;

@Injectable()
export class TournamentLifecycleService {
  constructor(
    private readonly tournamentRepo: HostedTournamentRepository,
    private readonly teamRepo: TeamRepository,
    private readonly applicationRepo: TournamentApplicationRepository,
    private readonly draftRepo: DraftRepository,
    private readonly stageRepo: StageRepository,
    private readonly matchupRepo: LeagueMatchupRepository,
    private readonly preseason: PreseasonService,
    private readonly transactions: TransactionRunner,
    private readonly logWriter: TournamentLogWriter,
  ) {}

  async transition(
    leagueSlug: string,
    tournamentSlug: string,
    sub: string,
    action: PhaseTransition,
    reason?: string,
    visibility?: TournamentVisibility,
  ): Promise<{ phase: string }> {
    const tournament = await this.tournamentRepo.findBySlug(
      leagueSlug,
      tournamentSlug,
    );
    assertAllowed(tournament, sub, action);

    const set: Record<string, unknown> = {};
    let outcomes: Awaited<ReturnType<typeof computeTournamentOutcomes>>["results"] = [];

    if (action === "return-to-setup") await this.assertNoApplications(tournament);
    if (action === "lock-roster") await this.assertRosterReady(tournament);
    if (action === "unlock-roster") await this.assertNoPoolStarted(tournament);
    if (action === "complete") {
      await this.assertMatchesResolved(tournament);
      outcomes = (
        await computeTournamentOutcomes(
          {
            stageRepo: this.stageRepo,
            teamRepo: this.teamRepo,
            matchupRepo: this.matchupRepo,
            draftRepo: this.draftRepo,
          },
          tournament,
          { final: true, crowd: await this.preseason.crowd(tournament) },
        )
      ).results;
      set["completedAt"] = new Date();
      set["finalOrganizers"] = tournament.organizersNow();
      set["visibility"] = visibility ?? "public";
    }

    const to = TRANSITION_TARGET[action];
    await this.transactions.run(async () => {
      const moved = await this.tournamentRepo.transitionPhase(
        tournament.id,
        tournament.phase,
        to,
        set,
      );
      if (!moved)
        throw new PDZError(ErrorCodes.TOURNAMENT.WRONG_PHASE, {
          action,
          reason: "The tournament changed phase while you were working. Reload and try again.",
        });
      if (action === "complete")
        await this.teamRepo.setOutcomes(
          tournament.id,
          new Map(outcomes.map((result) => [result.teamId, result])),
        );
      await this.logWriter.record(tournament, sub, {
        type: "tournament.phase",
        summary: TRANSITION_SUMMARY[action],
        target: { kind: "tournament" },
        details: {
          changes: [
            {
              field: "phase",
              label: "Phase",
              before: PHASE_LABELS[tournament.phase],
              after: PHASE_LABELS[to],
            },
            ...(set["visibility"] && set["visibility"] !== tournament.visibility
              ? [
                  {
                    field: "visibility",
                    label: "Visibility",
                    before: tournament.visibility,
                    after: set["visibility"],
                  },
                ]
              : []),
          ],
        },
        reason,
      });
    });
    return { phase: to };
  }

  private blocked(reasons: string[], extra: Record<string, unknown> = {}): never {
    throw new PDZError(ErrorCodes.TOURNAMENT.PHASE_BLOCKED, {
      reason: reasons.join(" "),
      reasons,
      ...extra,
    });
  }

  private async assertNoApplications(tournament: HostedTournament) {
    const applications = await this.applicationRepo.countByStatuses(
      tournament.id,
      ALL_APPLICATION_STATUSES,
    );
    if (applications > 0)
      this.blocked(["People have already applied, so sign-ups can't go back to setup."]);
  }

  private async assertRosterReady(tournament: HostedTournament) {
    const [pending, approved, pools] = await Promise.all([
      this.applicationRepo.countByStatuses(tournament.id, ["pending"]),
      this.teamRepo.countApprovedByPool(tournament.id),
      this.draftRepo.findAllByTournament(tournament.id),
    ]);
    const reasons: string[] = [];
    if (!tournament.tierListId) reasons.push("Attach a tier list.");
    if (pending > 0)
      reasons.push(
        `Decide ${pending} pending ${pending === 1 ? "application" : "applications"}.`,
      );
    if (approved.unassigned > 0)
      reasons.push(
        `Put ${approved.unassigned} approved ${approved.unassigned === 1 ? "team" : "teams"} in a pool.`,
      );
    if (pools.length === 0) reasons.push("Create at least one pool.");
    const thin = pools.filter(
      (pool) => (approved.byPool.get(pool._id.toString()) ?? 0) < 2,
    );
    if (thin.length)
      reasons.push(
        `Give ${thin.map((pool) => pool.name).join(", ")} at least two teams.`,
      );
    if (reasons.length) this.blocked(reasons);
  }

  private async assertNoPoolStarted(tournament: HostedTournament) {
    const pools = await this.draftRepo.findAllByTournament(tournament.id);
    if (pools.some((pool) => pool.status !== "PRE_DRAFT"))
      this.blocked(["A pool has started drafting, so the roster stays locked."]);
  }

  private async assertMatchesResolved(tournament: HostedTournament) {
    const matchups = await findUnresolvedMatchups(
      { stageRepo: this.stageRepo, matchupRepo: this.matchupRepo },
      tournament,
    );
    if (!matchups.length) return;
    this.blocked(
      [
        `${matchups.length} ${matchups.length === 1 ? "matchup has" : "matchups have"} no result.`,
      ],
      { matchups },
    );
  }
}
