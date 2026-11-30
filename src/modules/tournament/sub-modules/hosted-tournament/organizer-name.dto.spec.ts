import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import {
  CreateOrganizerInviteDto,
  OrganizerNameDto,
} from "./hosted-tournament.dto";

function checkLabel(name: unknown) {
  const dto = plainToInstance(CreateOrganizerInviteDto, { name });
  return { name: dto.name, valid: validateSync(dto).length === 0 };
}

function checkNickname(name: unknown) {
  const dto = plainToInstance(OrganizerNameDto, { name });
  return { name: dto.name, valid: validateSync(dto).length === 0 };
}

describe("CreateOrganizerInviteDto", () => {
  it.each(["Misty", "Gym Leader Misty", "Élodie", "Nurse_Joy2", "Lt. Surge"])(
    "accepts %j",
    (name) => {
      expect(checkLabel(name).valid).toBe(true);
    },
  );

  it("trims surrounding whitespace before validating", () => {
    expect(checkLabel("  Nurse Joy  ")).toEqual({
      name: "Nurse Joy",
      valid: true,
    });
  });

  it.each(["Jo", "_Brock", "Ash!", "a\tb", "x".repeat(25), "   ", 42])(
    "rejects %j",
    (name) => {
      expect(checkLabel(name).valid).toBe(false);
    },
  );
});

describe("OrganizerNameDto", () => {
  it.each(["", "   ", undefined])(
    "treats %j as no nickname, so the display name is used",
    (name) => {
      expect(checkNickname(name)).toEqual({ name: undefined, valid: true });
    },
  );

  it.each(["Jo", "_Brock", "x".repeat(25)])("rejects %j", (name) => {
    expect(checkNickname(name).valid).toBe(false);
  });
});
