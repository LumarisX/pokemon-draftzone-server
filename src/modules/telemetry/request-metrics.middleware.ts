import { runInRequest } from "@core/request/request-context";
import { Injectable, NestMiddleware } from "@nestjs/common";
import { randomBytes } from "crypto";
import { NextFunction, Request, Response } from "express";
import { TelemetryService } from "./telemetry.service";

const UNCOUNTED = new Set(["/telemetry", "/health"]);

function routeOf(request: Request): string | null {
  const path: unknown = request.route?.path;
  return typeof path === "string" ? path : null;
}

@Injectable()
export class RequestMetricsMiddleware implements NestMiddleware {
  constructor(private readonly telemetry: TelemetryService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const id = randomBytes(6).toString("hex");
    const started = performance.now();
    const endpoint = () => {
      const route = routeOf(request);
      return route ? `${request.method} ${route}` : null;
    };
    response.setHeader("X-Request-Id", id);

    response.on("finish", () => {
      const route = routeOf(request);
      const name = endpoint();
      const type = String(response.getHeader("content-type") ?? "");
      if (
        !route ||
        !name ||
        UNCOUNTED.has(route) ||
        request.method === "HEAD" ||
        type.startsWith("text/event-stream")
      )
        return;
      this.telemetry.recordRequest(
        name,
        performance.now() - started,
        response.statusCode,
        response.locals.errorCode,
      );
    });

    runInRequest({ id, endpoint }, next);
  }
}
