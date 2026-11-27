/**
 * D-01 suite, package-level plugin row.
 *
 * This module declares no Host behaviour of its own: the two halves live in
 * `./packages/market-radar` and `./packages/d01-quant`, each mounted by its own
 * subpath row (`d01-suite/market-radar`, `d01-suite/quant`).
 *
 * It exists because DSH ties a browser entry to a package by its bare name: a
 * row named `d01-suite` is what makes `dsh.client` — and therefore the one
 * generated `./client.js` that mounts both panels — part of the client graph.
 * Subpath rows never contribute a client entry, so removing this row would
 * leave the two panels' hosts running with no UI.
 */

/** Nothing to inject: the row only carries the package's browser half. */
export const name = 'd01-suite'

/** Keep the row addressable without registering routes or timers. */
export function apply() {}
