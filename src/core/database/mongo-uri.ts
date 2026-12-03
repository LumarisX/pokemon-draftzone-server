import { ConfigService } from "@nestjs/config";

export const LOCAL_MONGO_URI = "mongodb://127.0.0.1:27017/draftzone_dev";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function atlasUri(configService: ConfigService): string {
  const dbUser = encodeURIComponent(
    configService.get<string>("MONGODB_USER") ?? "",
  );
  const dbPass = encodeURIComponent(
    configService.get<string>("MONGODB_PASS") ?? "",
  );
  return `mongodb+srv://${dbUser}:${dbPass}@draftzonedatabase.5nc6cbu.mongodb.net/draftzone?retryWrites=true&w=majority&appName=DraftzoneDatabase`;
}

function parts(uri: string): { hosts: string[]; database: string } {
  const rest = uri.replace(/^mongodb(\+srv)?:\/\//, "");
  const withoutAuth = rest.includes("@") ? rest.slice(rest.lastIndexOf("@") + 1) : rest;
  const [hostList, path = ""] = withoutAuth.split(/\/(.*)/s);
  const hosts = hostList
    .split(",")
    .map((host) => host.replace(/:\d+$/, ""))
    .filter(Boolean);
  return { hosts, database: path.split("?")[0] };
}

export function isLocalMongoUri(uri: string): boolean {
  const { hosts } = parts(uri);
  return hosts.length > 0 && hosts.every((host) => LOCAL_HOSTS.has(host));
}

export function describeMongoUri(uri: string): string {
  const { hosts, database } = parts(uri);
  return `${hosts.join(",")}/${database || "(default)"}`;
}

export function buildMongoUri(configService: ConfigService): string {
  const target = configService.get<string>("PDZ_DATABASE");
  const override = configService.get<string>("MONGODB_URI");

  if (target === "prod") return atlasUri(configService);
  if (target === "local") {
    const uri = override || LOCAL_MONGO_URI;
    if (!isLocalMongoUri(uri))
      throw new Error(
        `PDZ_DATABASE=local, but MONGODB_URI points at ${describeMongoUri(uri)}, which is not a local database`,
      );
    return uri;
  }
  if (target)
    throw new Error(`PDZ_DATABASE must be "local" or "prod", not "${target}"`);

  return override || atlasUri(configService);
}
