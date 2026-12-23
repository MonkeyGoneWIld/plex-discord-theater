/**
 * A route's handler that fails after its first await reaches the error handler.
 *
 * Express 4 looks only at what a handler throws at once: the promise of an
 * async one was nobody's, so a full disk under /api/register, or Plex away
 * under a subtitle's route, left the page waiting for an answer that never
 * came, and ended the server where nothing listened for such failures
 * (LOG_TO_FILE=0). Imported for its effect, on every router there is.
 */
import { createRequire } from "node:module";
import type { NextFunction, Request, Response } from "express";

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;
const Layer = createRequire(import.meta.url)("express/lib/router/layer.js") as {
  prototype: { handle_request: (this: { handle: Handler }, req: Request, res: Response, next: NextFunction) => void };
};

Layer.prototype.handle_request = function handle(req, res, next) {
  const fn = this.handle;
  // One that takes errors, not requests: Express's own rule.
  if (fn.length > 3) {
    next();
    return;
  }
  try {
    const answer = fn(req, res, next) as { catch?: unknown } | undefined;
    if (typeof answer?.catch === "function") {
      (answer as unknown as Promise<unknown>).catch((err: unknown) => {
        // Answered already: only the log has any use for it.
        if (res.writableEnded || res.destroyed) console.error("[Route] failed after answering", req.method, req.path, err);
        else next(err ?? new Error("the handler failed"));
      });
    }
  } catch (err) {
    next(err);
  }
};

/** Last in an app: a handler that failed is answered, in the API's own shape and with nothing of what went wrong. */
export function answerFailures(err: unknown, req: Request, res: Response, next: NextFunction): void {
  const status = Number((err as { status?: unknown } | null)?.status);
  const known = status >= 400 && status < 500;
  if (!known) console.error("[Route] failed", req.method, req.path, err);
  if (res.headersSent) {
    // Partway through an answer: broken off, so nobody takes it for whole.
    next(err);
    return;
  }
  const code = known ? status : 500;
  res.removeHeader("Cache-Control");
  if (req.path.startsWith("/api/")) res.status(code).json({ error: known ? "The request could not be read." : "Something went wrong on the server. Please try again." });
  else res.status(code).type("text").send(known ? "The request could not be read." : "Something went wrong on the server. Please try again.");
}
