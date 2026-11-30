/**
 * Solid Ten Sign (final31 test, T1): a promise that rejects with nobody waiting for it ends a
 * Node process by default. This app is one process for every signer and sender, so one such
 * promise in any library stopped the whole service (seen: `trpc-to-openapi` and an unsupported
 * content type). With this handler the rejection is logged and the process keeps serving.
 *
 * The request that caused it has already been answered or fails on its own; no other request
 * shares its state. Each cause that shows up in the log is still a defect to fix at its source.
 */
declare global {
  // eslint-disable-next-line no-var
  var __solidten_unhandled_rejections__: { installed: boolean; count: number } | undefined;
}

const state = () => {
  globalThis.__solidten_unhandled_rejections__ ??= { installed: false, count: 0 };

  return globalThis.__solidten_unhandled_rejections__;
};

export const getUnhandledRejectionCount = () => state().count;

export const logUnhandledRejection = (reason: unknown) => {
  const current = state();
  current.count += 1;

  const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);

  // Bounded: a rejection can carry a very large message.
  console.error(`[solidten] unhandled rejection #${current.count} (process kept alive): ${text.slice(0, 4000)}`);
};

export const installUnhandledRejectionHandler = () => {
  const current = state();

  if (current.installed) {
    return;
  }

  current.installed = true;
  process.on('unhandledRejection', logUnhandledRejection);
};
