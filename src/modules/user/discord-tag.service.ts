import { DiscordService } from "@modules/discord/discord.service";
import { Injectable } from "@nestjs/common";
import { DELETED_ACCOUNT_NAME, displayNameOrFallback } from "./user.identity";
import { UserService } from "./user.service";

@Injectable()
export class DiscordTagService {
  constructor(
    private readonly users: UserService,
    private readonly discord: DiscordService,
  ) {}

  async tagsFor(
    accountIds: ReadonlyArray<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const people = await this.users.namesFor(accountIds);
    const tags = new Map<string, string>();
    for (const accountId of accountIds) {
      if (!accountId || tags.has(accountId)) continue;
      const person = people.get(accountId);
      tags.set(
        accountId,
        person
          ? (this.discord.mention(person.discordId ?? undefined) ??
              displayNameOrFallback(person.displayName, person.username))
          : DELETED_ACCOUNT_NAME,
      );
    }
    return tags;
  }

  async tagOf(accountId: string | null | undefined): Promise<string | null> {
    if (!accountId) return null;
    return (await this.tagsFor([accountId])).get(accountId) ?? null;
  }
}
