import { registerDecorator, ValidationOptions } from "class-validator";
import { hasUniqueVictims } from "./kos";

export function HasUniqueVictims(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "hasUniqueVictims",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate: (value: unknown) => hasUniqueVictims(value),
        defaultMessage: () =>
          "Each Pokémon can only be knocked out once per game.",
      },
    });
  };
}
