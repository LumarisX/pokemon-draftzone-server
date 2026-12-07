import { createHash, randomInt } from "node:crypto";

export type BracketSlotInput =
  | { type: "seed"; seed: number }
  | { type: "winner"; from: string }
  | { type: "loser"; from: string };

export const CERTIFIED_SHUFFLE_ALGORITHM = "fisher-yates-csprng-v1";

export interface CertifiedShuffleResult {
  seedOrder: string[];
  inputTeamsHash: string;
  algorithmVersion: string;
}

export function certifiedRandomSeedOrder(
  teamIds: string[],
): CertifiedShuffleResult {
  const canonical = [...teamIds].sort();
  const inputTeamsHash = createHash("sha256")
    .update(canonical.join("\n"))
    .digest("hex");

  const seedOrder = [...canonical];
  for (let i = seedOrder.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [seedOrder[i], seedOrder[j]] = [seedOrder[j], seedOrder[i]];
  }

  return {
    seedOrder,
    inputTeamsHash,
    algorithmVersion: CERTIFIED_SHUFFLE_ALGORITHM,
  };
}
