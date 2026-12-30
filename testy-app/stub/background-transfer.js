// Stub of the native module: records what the outbox asked the system to send.
export const transfers = [];
export const retired = [];
export async function backgroundFetch(opts) { transfers.push(opts); return { id: opts.id }; }
export async function retireBackgroundFetch(opts) { retired.push(opts.id); }
