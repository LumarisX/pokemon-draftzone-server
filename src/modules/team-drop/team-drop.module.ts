import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { TeamDropRepository } from "./team-drop.repository";
import { TeamDropEntity, TeamDropSchema } from "./team-drop.schema";

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: TeamDropEntity.name, schema: TeamDropSchema },
    ]),
  ],
  providers: [TeamDropRepository],
  exports: [TeamDropRepository],
})
export class TeamDropModule {}
