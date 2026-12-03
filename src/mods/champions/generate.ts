import { join } from "path";
import { TableFile, vendor, VendorTarget } from "../ps-vendor";

const MODS_ROOT = join(__dirname, "..");

const MASTER = "dd7a835cdc34cc02cbbfbc5c2e5dd6e21179ed24";

const REGMC_FINAL = "75b873fd929db7ebf13288ba446ed5acde2c80d4";

const REGMA_FINAL = "81c39fb3facd0c82bc6753295b2b079190fa3e6f";

const TABLES: TableFile[] = ["formats-data", "learnsets", "items", "moves"];

const REGULATIONS: VendorTarget[] = [
  {
    dir: "md",
    path: "data/mods/champions",
    ref: MASTER,
    note: "head regulation; upstream keeps it in data/mods/champions",
  },
  {
    dir: "mc",
    path: "data/mods/champions",
    ref: REGMC_FINAL,
    note: "replaced upstream when M-D landed; pinned to its final commit",
  },
  {
    dir: "mb",
    path: "data/mods/championsregmb",
    ref: MASTER,
    note: "upstream expresses M-B as a delta over the head regulation",
  },
  {
    dir: "ma",
    path: "data/mods/championsregma",
    ref: REGMA_FINAL,
    note: "removed upstream when M-C landed; pinned to its final commit",
  },
];

async function main() {
  await vendor(MODS_ROOT, __dirname, TABLES, REGULATIONS);
  console.log(
    "\nRegenerated. Run `npx jest --runInBand src/core/data/rulesets` to " +
      "review the legality diff before committing.",
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
