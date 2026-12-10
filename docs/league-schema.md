# League pipeline schema map

Hand-built from `src/modules/**/*.schema.ts` on 2026-12-06. The schema files are the truth;
when this disagrees with them, fix this file. Fields that are obvious from their name are
left out of the diagram.

View with the "Markdown Preview Mermaid Support" VS Code extension, or paste the block into
the [Mermaid Live Editor](https://mermaid.live).

```mermaid
erDiagram
    League {
        ObjectId _id PK
        string slug UK
        string name
        string owner "account id (Auth0 sub), plain string"
        object_array organizers "sub; run the league and every tournament in it"
        boolean listed "optional"
    }

    LeagueOrganizerInvite {
        ObjectId leagueId FK "-> League"
        string tokenHash "the link's token, hashed"
        Date expiresAt
        string acceptedBy "optional account id"
    }

    HostedTournament {
        ObjectId _id PK
        string slug UK
        ObjectId league FK "-> League"
        ObjectId tierList FK "-> TierList, optional"
        Date signUpDeadline
        Date draftStart "optional, display only"
        Date draftEnd "optional, display only"
        Date seasonStart "optional"
        Date seasonEnd "optional"
        string signUpAccess "open | invite | closed"
        object_array signUpQuestions
        string format
        string ruleset
        object draftCount "min/max"
        number pointTotal "optional"
        object_array tierRequirements "tierId/required/max"
        number tradePointLimit "optional; unset means no cap"
        object forfeit "gameDiff/pokemonDiff"
        string diffMode "pokemon | game"
        object standingsRules "optional; points + tiebreakers"
        ObjectId_array stages FK "-> Stage[]"
        object_array rounds "THE schedule axis: _id/name/matchDeadline/tradeDeadline"
        number currentRoundIndex "index into rounds[], -1 = not started"
        object_array trades "embedded; side1/side2/status/activeRoundId"
        number tradesVersion "optimistic-concurrency counter for trades"
        number rosterVersion "optimistic-concurrency counter for rosters"
        object discordSettings "optional; guild link, coach role, sign-up channel"
        object matchSettings "chat/coachReporting; read as !== false"
        Date firstResultAt "optional; closes preseason power rankings"
        string phase "setup|signups|roster-locked|drafting|matches|completed"
        Date completedAt "optional; set with the outcome snapshot"
        object_array finalOrganizers "snapshot at completion"
        number logSeq "next TournamentLog seq"
    }

    Draft {
        ObjectId _id PK
        string slug "unique per tournamentId"
        ObjectId tournamentId FK "-> HostedTournament"
        string status "PRE_DRAFT | IN_PROGRESS | PAUSED | COMPLETED"
        boolean sequentialTurns
        string orderProgression "snake | linear | thuemorse"
        boolean useRandomSeeding "default true; drawn once, see Draft order"
        ObjectId_array teamOrder "-> Team[]; the drawn or organizer-set order"
        date orderDrawnAt "null until a random order is drawn"
        string orderDrawTrigger "organizer | scheduled | start | legacy"
        date orderRevealAt "scheduled draw, fires once the roster is locked"
        number counter "picks made so far"
        number pickVersion "optimistic-concurrency counter for picks"
        string picksVisibleTo "everyone | ownTeam"
        boolean allowDuplicates
        boolean allowRemovals
        string channelId "optional, Discord"
    }

    Team {
        ObjectId _id PK
        string slug UK
        ObjectId tournamentId FK "-> HostedTournament"
        ObjectId draftId FK "-> Draft (its pool), optional"
        ObjectId primaryCoach FK "-> Coach, optional"
        ObjectId identityId FK "-> TeamIdentity, optional"
        string teamName
        string status "approved | dropped"
        object_array_array picks "the team's queued picks for auto-pick"
        object_array pickLog "the draft history; .picker -> Coach"
        number skipCount
        object_array nameHistory
        object outcome "snapshot at completion: placement, record, mvp, achievements"
    }

    Coach {
        ObjectId _id PK
        string auth0Id "account id"
        ObjectId teamId FK "-> Team"
        string name "per-tournament name, prefilled from displayName"
        string gameName
        string discordName "synced from the account"
        string timezone
        string role "optional"
        Date leftAt "optional; replaced or removed"
        Date completedAt "optional; the coach marked their own season done"
    }

    TournamentApplication {
        ObjectId _id PK
        ObjectId tournamentId FK "-> HostedTournament"
        string auth0Id "unique per tournament"
        string intent "team | sub"
        string status "pending | waitlisted | approved | denied"
        string preferredTeamName
        object_array answers "questionId/values"
        ObjectId joinTeamId FK "-> Team, optional (a sub joining a team)"
        ObjectId resultingTeamId FK "-> Team, set when seated"
        ObjectId resultingCoachId FK "-> Coach, set when seated"
    }

    Stage {
        ObjectId _id PK
        string slug UK
        ObjectId tournamentId FK "-> HostedTournament"
        number order "position among the tournament's stages"
        string type "round-robin | single/double/triple-elimination | swiss | custom"
        boolean public "only an explicit false hides"
        object_array entrants "seed order; kind team|place|open; team, or place N of sourceStage"
        object_array seedingLog "method certified-random|manual, seededBy, inputTeamsHash"
    }

    LeagueMatchup {
        ObjectId _id PK
        string slug UK
        ObjectId tournamentId FK "-> HostedTournament"
        ObjectId stage FK "-> Stage"
        ObjectId round "a HostedTournament.rounds[]._id, not a collection"
        object side1 "team -> Team, slot seed|winner|loser, score, paste, notes"
        object side2 "same as side1"
        object_array results "per game: replay, winner, per-side score + Map of pokemon stats"
        string winner "side1 | side2 | draw"
        boolean forfeit
        string status "unset | pending (report held) | approved"
        object report "a coach report awaiting approval"
        string advances "side1 | side2 | none; manual bracket override"
        Date scheduledDate "optional"
    }

    TierList {
        ObjectId _id PK
        string slug
        object owner "a user or a league"
        ObjectId tournament FK "-> HostedTournament when it belongs to one, optional"
        ObjectId copiedFrom FK "-> TierList, optional"
        Map pokemon
        object_array tiers
        object banned
        number version "bumped per save; revisions in tierlistrevisions"
        boolean featured "staff spotlight"
        boolean official "staff: the canonical list for its format and ruleset"
        Date retiredAt "optional"
    }

    TournamentLog {
        ObjectId tournament FK "-> HostedTournament"
        number seq "from HostedTournament.logSeq"
        string actor "account id"
        string type
        string summary
        object target "kind/id/name"
    }

    TournamentMessage {
        ObjectId tournament FK "-> HostedTournament"
        string channel "tournament | matchup | ..."
        string target
        string author "account id"
        string authorRole "organizer | coach | spectator"
        Date deletedAt "optional"
    }

    RankingBallot {
        ObjectId tournament FK "-> HostedTournament"
        string account "account id"
        object_array grades "team -> Team, pool -> Draft, grade, order"
    }

    TeamIdentity {
        string owner "account id"
        string name
        string logo "optional"
    }

    League ||--o{ HostedTournament : "hosts"
    League ||--o{ LeagueOrganizerInvite : "invites organizers"
    HostedTournament ||--o{ Draft : "pools"
    HostedTournament ||--o{ Stage : "stages"
    HostedTournament ||--o{ TournamentApplication : "sign-ups"
    HostedTournament ||--o{ Team : "teams"
    HostedTournament ||--o{ LeagueMatchup : "matchups"
    HostedTournament |o--o| TierList : "drafts from"
    HostedTournament ||--o{ TournamentLog : "log"
    HostedTournament ||--o{ TournamentMessage : "chat"
    HostedTournament ||--o{ RankingBallot : "power rankings"
    Draft ||--o{ Team : "Team.draftId"
    TournamentApplication |o--o| Team : "resultingTeamId"
    Team ||--o{ Coach : "Coach.teamId (virtual Team.coaches)"
    Team |o--o| Coach : "primaryCoach"
    Team }o--o| TeamIdentity : "identityId"
    Stage ||--o{ LeagueMatchup : "owns"
    Stage }o--o{ Team : "entrants, in seed order"
    LeagueMatchup }o--o{ Team : "side1.team / side2.team"
```

## Collections

| Entity                       | Collection                              |
| ---------------------------- | --------------------------------------- |
| League                       | `leagues`                               |
| LeagueOrganizerInvite        | `leagueorganizerinvites`                |
| HostedTournament             | `leaguetournaments`                     |
| Draft (a pool)               | `leaguedrafts`                          |
| Team                         | `leagueteams`                           |
| Coach                        | `leaguecoaches`                         |
| TournamentApplication        | `tournamentapplications`                |
| Stage                        | `leaguestages`                          |
| LeagueMatchup                | `leaguematchups`                        |
| TierList / revisions         | `leaguetierlists` / `tierlistrevisions` |
| TournamentLog                | `tournamentlogs`                        |
| TournamentMessage            | `tournamentmessages`                    |
| RankingBallot / grade events | `rankingballots` / `rankinggradeevents` |
| TeamIdentity                 | `teamidentities`                        |

## People: application → coach → team

- A sign-up is a `TournamentApplication` (one per account per tournament). Approving and
  seating one creates a `Team` and a `Coach` and records both on the application.
- A `Coach` is one account's seat on one team. A team can have several (`Team.coaches`
  virtual over `Coach.teamId`); `Team.primaryCoach` is the one shown. Replacing a coach
  sets the old seat's `leftAt` rather than deleting it.
- Coach profile fields are copies taken at seating. `display-name-sync` and
  `discord-name-sync` push account changes into running coaches and open applications.
- **Coach↔team links are fragile:** deleting a coach orphans its team and 500s every page
  in that tournament. Swap coaches through `replaceCoach`.

## Rosters are derived

A team's roster is never stored. `getRosterByRound()` (`stage/domain/roster.ts`) folds
`Team.pickLog` (the draft, edited in place by removals) with the tournament's approved
`trades`, applied by the round each became active. `getLatestRoster()` is that fold at the
last round. `Team.picks` is the auto-pick queue, not the roster.

## Draft order

`getDraftOrder()` (`draft/domain/pick-order.ts`) is the only reader. A random pool is drawn
once (`crypto`), stored in `teamOrder` with `orderDrawnAt` and `orderDrawTrigger`
(organizer, scheduled, start, legacy), and revealed the moment it is drawn. Until then the
order is hidden (`orderHidden`): the API sends no `teamOrder` and names slots Team 1, Team 2.
A drawn or manual order reads `teamOrder`, appending any team missing from it. A pool that
started before draws were stored and was never migrated falls back to the old id-seeded
shuffle (`legacyShuffle`).

## The round axis

A matchup is located by **two** references, and both are needed:

- `LeagueMatchup.stage`: which competition it belongs to.
- `LeagueMatchup.round`: **when** it is played, a `HostedTournament.rounds[]._id`.

Rounds are tournament-wide, so concurrent stages share a round and its deadlines; a round
id alone does **not** identify one stage's matchups. `findByRoundsInStage(stageId,
roundIds)` filters on both.

Slot advancement (`side.slot = {type: "seed"|"winner"|"loser", seed, matchId}`) is
deliberately **not** stage-scoped: `slot.matchId` is a matchup `_id`, and a playoff stage's
slots are fed by matches in the stage before it.

## Where a stage's teams live

`Stage.entrants` is the only store (`seedTeamsOf()` in `stage/domain/entrants.ts`). The
list is positional: **seed N is entry N - 1**, and reordering renumbers the bracket. An
entrant is a team, a place from an earlier stage (`place` of `sourceStage`), or open.

A bracket save sends one of two inputs per stage: `seedGroups` (all teams; resolved by
`resolveSeedGroups`, logged in `seedingLog`, certified-random when asked) or `entrants`
(any mix); neither keeps what is stored. Both write `entrants`. A stage is **drawn**
(`isDrawn()`) when its seeds came from `seedGroups` and are all teams; once it has matchups
its order is locked (`STG-006`) and teams can only be appended. Other stages lock only the
seeds that already have results.

Stage membership is never mirrored onto `Team`; `Team.draftId` is the one fixed grouping
(which pool the team drafted in). A team can appear in several stages.

## Results

A coach report lands in `LeagueMatchup.report` with `status: "pending"` when it needs
approval. Approving copies its games into `results`, sets each side's `score`, `winner` and
`forfeit`, sets `status: "approved"`, clears `report`, and runs bracket advancement.
Organizer reports apply directly. Standings, outcomes, achievements and power-ranking
metrics are all computed from matchups on read; completion snapshots `Team.outcome` and
`finalOrganizers`.

## Phase

`HostedTournament.phase` is stored, never derived on write. Organizers move it with
`POST …/phase` (Open Sign-Ups, Return to Setup, Lock Roster, Unlock Roster, Complete
Tournament); the draft engine moves it to `drafting` when a pool starts and `matches` when every
pool is done, in the same transaction, forward only. Nothing moves it back once drafting
starts, and `completed` is final. Rules per phase live in `PHASE_RULES`
(`src/modules/tournament/tournament-phase.ts`).

Pools have their own state, derived from `LeagueDraft.status` plus `playingAt`: Forming,
Drafting, Done, Playing. `playingAt` is set when the first result or coach report involving
one of the pool's teams is recorded, in the same transaction, and never cleared. A rule
that names `pools` checks every pool involved (the drafting pool, both teams' pools for a
match, every team's pool for a trade). A pool never leaves Done: it completes when its turn
order runs out, and a team still short makes up its picks while the pool is Done or Playing
(`makeup-picks`).

## Account ids

Every reference to a person is the Auth0 `sub` as a plain string (`owner`, `auth0Id`,
`actor`, `author`, `account`, `createdBy`, `decidedBy`, `seededBy`, ...). Names are
resolved on read (`UserService.displayNamesFor`); only `Coach.name`,
`TournamentApplication.name` and the chat report snapshot still store one. A tier list's
byline is its owner's display name, or the league's name. Account merges rewrite them with the generic sweep in
`user/account-id-rewriter.ts`.

## Legacy still in the data

- `Stage.teamIds`: nothing reads it; `scripts/migrate-stage-entrants.ts` copies it into
  `entrants` and, with `--drop`, unsets it.
- `HostedTournament.currentStageIndex`: in the schema, read nowhere.

## History

Completed migrations; scripts in `scripts/complete/`.

- **Sections → stages (applied 2026-08-01).** A stage used to own a round axis shared by
  its `sections[]`. Each section became its own stage, and the round axis and trades moved
  up to the tournament. The stage-level `rounds`, `pools`, `sections`, `trades` and
  `currentRoundIndex` are gone from the schema, along with the compatibility layer that
  read both shapes.
- **Division → Draft + Stage.** `Division` conflated a draft pool with post-draft
  scheduling. `Draft` is the pool (`Team.draftId` replaced `Team.divisionId`); `Stage` is
  an ordered, typed phase. `Team.draft` was renamed `Team.pickLog`.
- **Keys → slugs.** A document's own id is a bare `slug`; references keep a prefix
  (`leagueSlug`, `tournamentSlug`). ObjectIds were untouched.
- **Competition settings off `TierList`.** Format, ruleset, draft count, points and tier
  requirements moved onto the tournament so tournaments can share a tier list.
- **Coach↔team.** `Team.coach` and the one-coach-per-team rule were replaced by
  `Coach.teamId` seats plus `Team.primaryCoach`; `Coach.teamName`, `.logo` and `.status`
  were removed earlier.
