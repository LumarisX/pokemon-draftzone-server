import { AsyncLocalStorage } from "async_hooks";

const requests = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function requestHandoff(
  _request: unknown,
  _response: unknown,
  next: () => void,
): void {
  requests.run(new Map(), next);
}

export function shareInRequest<T>(
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const held = requests.getStore();
  if (!held) return load();
  const existing = held.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const loading = load();
  held.set(key, loading);
  return loading;
}

export function takeFromRequest<T>(key: string): Promise<T> | undefined {
  const held = requests.getStore();
  const existing = held?.get(key) as Promise<T> | undefined;
  held?.delete(key);
  return existing;
}
