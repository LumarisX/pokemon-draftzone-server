import { AsyncLocalStorage } from "async_hooks";

export interface RequestContext {
  id: string;
  endpoint: () => string | null;
}

const contexts = new AsyncLocalStorage<RequestContext>();

export function runInRequest(context: RequestContext, next: () => void): void {
  contexts.run(context, next);
}

export function currentRequest(): RequestContext | undefined {
  return contexts.getStore();
}
