import { getFormat } from "@core/data/formats/formats";
import { Injectable } from "@nestjs/common";
import {
  LearnsetsDto,
  PokemonDataDto,
  PokemonFormeDto,
  PokemonMoveDto,
  RandomPokemonDto,
} from "./pokemon-data.dto";
import { DataRepository } from "./data.repository";
import { EncodedPayload, encodePayload } from "./encoded-payload";
import { PokemonDataMapper } from "./pokemon-data.mapper";

@Injectable()
export class DataService {
  constructor(private readonly dataRepository: DataRepository) {}

  async getFormats() {
    return this.dataRepository.getFormats();
  }

  async getFormatsLegacy(): Promise<string[]> {
    return this.dataRepository.getFormatsLegacy();
  }

  async getRulesets() {
    return this.dataRepository.getRulesets();
  }

  async getRulesetsLegacy(): Promise<string[]> {
    return this.dataRepository.getRulesetsLegacy();
  }

  private readonly payloads = new Map<string, Promise<EncodedPayload>>();

  async getPokemonList(rulesetId: string): Promise<PokemonDataDto[]> {
    const species = this.dataRepository.getSpeciesForRuleset(rulesetId);
    return Promise.all(
      species.map((specie) => PokemonDataMapper.toDto(specie)),
    );
  }

  async getLearnsets(rulesetId: string): Promise<LearnsetsDto> {
    const species = this.dataRepository.getSpeciesForRuleset(rulesetId);
    const learnsets = await Promise.all(
      species.map(async (specie) => ({
        id: specie.id,
        moves: await specie.learnset(),
      })),
    );
    const names = new Map<string, string>();
    for (const { moves } of learnsets)
      for (const move of moves) names.set(move.id, move.name);
    const moves = [...names]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, name]) => ({ id, name }));
    const indexOf = new Map(moves.map((move, index) => [move.id, index]));
    return {
      moves,
      learnsets: Object.fromEntries(
        learnsets.map(({ id, moves: learned }) => [
          id,
          learned
            .map((move) => indexOf.get(move.id)!)
            .sort((a, b) => a - b),
        ]),
      ),
    };
  }

  getPokemonPayload(
    rulesetId: string,
    includeLearns: boolean,
  ): Promise<EncodedPayload> {
    const variant = includeLearns ? "full" : "lean";
    return this.payload(`pokemon:${variant}:${rulesetId}`, async () => {
      const list = await this.getPokemonList(rulesetId);
      return includeLearns
        ? list
        : list.map(({ learns: _learns, ...pokemon }) => pokemon);
    });
  }

  getLearnsetsPayload(rulesetId: string): Promise<EncodedPayload> {
    return this.payload(`learnsets:${rulesetId}`, () =>
      this.getLearnsets(rulesetId),
    );
  }

  private payload(
    key: string,
    build: () => Promise<unknown>,
  ): Promise<EncodedPayload> {
    let pending = this.payloads.get(key);
    if (!pending) {
      const payloads = this.payloads;
      const built = build().then(encodePayload);
      built.catch(() => {
        if (payloads.get(key) === built) payloads.delete(key);
      });
      payloads.set(key, built);
      pending = built;
    }
    return pending;
  }

  async getRandomPokemon(
    rulesetId: string,
    count: number,
    formatId: string,
    options: { tier?: string; banned?: string[] } = {},
  ): Promise<RandomPokemonDto[]> {
    const format = getFormat(formatId);
    const species = this.dataRepository.getRandomSpecies(rulesetId, count, {
      ...options,
      doubles: format.doubles,
    });

    return species.map((specie) =>
      PokemonDataMapper.toRandomDto(specie, format.level),
    );
  }

  async getPokemonMoves(
    rulesetId: string,
    pokemonId: string,
  ): Promise<PokemonMoveDto[]> {
    const learnset = await this.dataRepository.getMovesForPokemon(
      rulesetId,
      pokemonId,
    );

    return learnset.map((move) => ({
      id: move.id,
      name: move.name,
      type: move.type,
      category: move.category,
      basePower: move.basePower,
      accuracy: move.accuracy,
      pp: move.pp,
      priority: move.priority,
      target: move.target,
    }));
  }

  async getPokemonFormes(
    rulesetId: string,
    pokemonId: string,
  ): Promise<PokemonFormeDto[]> {
    const formes = this.dataRepository.getFormesForPokemon(
      rulesetId,
      pokemonId,
    );

    return formes.map((forme) => PokemonDataMapper.toFormeDto(forme));
  }
}
