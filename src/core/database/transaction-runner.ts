import { Injectable } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { AsyncLocalStorage } from "async_hooks";
import { Connection } from "mongoose";

const running = new AsyncLocalStorage<true>();

export function inTransaction(): boolean {
  return running.getStore() === true;
}

@Injectable()
export class TransactionRunner {
  constructor(@InjectConnection() private readonly connection: Connection) {
    connection.base.set("transactionAsyncLocalStorage", true);
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.connection.transaction(() => running.run(true, work));
  }
}
