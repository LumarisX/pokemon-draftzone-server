import { BracketSlotInput } from "./bracket";

export interface TournamentBracketStageInput {
  key: string;
  type: string;
  teamCount: number;
}

export interface TournamentBracketMatchInput {
  key: string;
  stageKey: string;
  roundIndex: number;
  position?: number;
  label?: string;
  a: BracketSlotInput;
  b: BracketSlotInput;
}

function replaysSeeds(stageType: string): boolean {
  return stageType === "round-robin" || stageType === "swiss";
}

export function validateTournamentBracket(
  stages: TournamentBracketStageInput[],
  matches: TournamentBracketMatchInput[],
  roundCount: number,
): string[] {
  const errors: string[] = [];

  const stageByKey = new Map(stages.map((stage) => [stage.key, stage]));
  for (const [index, stage] of stages.entries()) {
    if (stages.findIndex((s) => s.key === stage.key) !== index)
      errors.push(`Duplicate stage key "${stage.key}"`);
  }

  const byKey = new Map<string, TournamentBracketMatchInput>();
  for (const match of matches) {
    if (byKey.has(match.key)) errors.push(`Duplicate match key "${match.key}"`);
    byKey.set(match.key, match);

    if (!stageByKey.has(match.stageKey))
      errors.push(
        `Match "${match.key}" belongs to unknown stage "${match.stageKey}"`,
      );

    if (
      !Number.isInteger(match.roundIndex) ||
      match.roundIndex < 0 ||
      match.roundIndex >= roundCount
    ) {
      errors.push(
        `Match "${match.key}" has round index ${match.roundIndex}, expected 0..${roundCount - 1}`,
      );
    }
  }

  const seedsByStage = new Map<string, Set<number>>();
  const seenSeedInStage = new Set<string>();
  const consumedEdges = new Set<string>();

  for (const match of matches) {
    const stage = stageByKey.get(match.stageKey);

    for (const slot of [match.a, match.b]) {
      if (slot.type === "seed") {
        if (!stage) continue;

        if (
          !Number.isInteger(slot.seed) ||
          slot.seed < 1 ||
          slot.seed > stage.teamCount
        ) {
          errors.push(
            `Match "${match.key}" uses seed ${slot.seed} of stage "${stage.key}", expected 1..${stage.teamCount}`,
          );
          continue;
        }

        const seeds = seedsByStage.get(stage.key) ?? new Set<number>();
        seeds.add(slot.seed);
        seedsByStage.set(stage.key, seeds);

        if (!replaysSeeds(stage.type)) {
          const key = `${stage.key}:${slot.seed}`;
          if (seenSeedInStage.has(key))
            errors.push(
              `Seed ${slot.seed} enters stage "${stage.key}" more than once`,
            );
          seenSeedInStage.add(key);
        }
        continue;
      }

      if (slot.from === match.key) {
        errors.push(`Match "${match.key}" references itself`);
        continue;
      }
      if (!byKey.has(slot.from)) {
        errors.push(
          `Match "${match.key}" references missing match "${slot.from}"`,
        );
        continue;
      }
      const edge = `${slot.type}:${slot.from}`;
      if (consumedEdges.has(edge))
        errors.push(`${slot.type} of "${slot.from}" is used more than once`);
      consumedEdges.add(edge);
    }
  }

  for (const stage of stages) {
    const seeds = seedsByStage.get(stage.key);
    if (!seeds) continue;

    for (let seed = 1; seed <= stage.teamCount; seed++) {
      if (!seeds.has(seed))
        errors.push(`Seed ${seed} of stage "${stage.key}" never plays`);
    }
  }

  const state = new Map<string, "visiting" | "done">();
  const visit = (key: string): boolean => {
    if (state.get(key) === "done") return false;
    if (state.get(key) === "visiting") return true;
    state.set(key, "visiting");
    const match = byKey.get(key);
    if (match) {
      for (const slot of [match.a, match.b]) {
        if (slot.type !== "seed" && byKey.has(slot.from) && visit(slot.from))
          return true;
      }
    }
    state.set(key, "done");
    return false;
  };
  for (const match of matches) {
    if (visit(match.key)) {
      errors.push(`Cycle detected involving match "${match.key}"`);
      break;
    }
  }

  return errors;
}
