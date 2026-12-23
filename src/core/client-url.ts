import { ConfigService } from "@nestjs/config";

const DEFAULT_CLIENT_URL = "https://pokemondraftzone.com";

export function clientUrl(config: ConfigService, path: string): string {
  const base = config.get<string>("CLIENT_URL") ?? DEFAULT_CLIENT_URL;
  return `${base.replace(/\/+$/, "")}${path}`;
}
