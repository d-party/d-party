/**
 * `idle` before create / join, `connected` after the server acknowledged it,
 * `reconnecting` while the session is trying to get back into the room after the
 * socket dropped, `failed` once it gave up (or never got in), `maintenance` when
 * the health check failed.
 */
export type ConnectionStatus =
  "idle" | "connected" | "reconnecting" | "failed" | "maintenance";
