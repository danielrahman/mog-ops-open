import { enrich, fetchDeliveries, rights, RohlikApi, SignInRequired, type Credentials, type Pending } from "./rohlik-api";
import { parseImport } from "./rohlik-data";
import { pantryStats, saveDeliveries } from "./pantry";
import { seal as sealValue, unseal as unsealValue, type Sealed } from "./seal";
import { getKv, setKv } from "./store";
import { addDays, calendarDate, isoLocal } from "./time";

const pendingKey = "rohlik:pending";
const linkedKey = "rohlik:credentials";
const statusKey = "rohlik:status";
const ttl = 20 * 60_000;

type SyncStatus = {
  attempt?: number;
  success?: number;
  issue?: "login" | "unavailable" | "labels";
  detail?: string; // what refused the last sync, never a token
  retry?: number[];
  clientExpiry?: number;
  renewable?: boolean;
};
type Dependencies = {
  sql: SqlStorage;
  token: string;
  now: () => number;
  write: <T>(fn: () => T) => Promise<T>;
  changed: () => void;
  notify: () => void;
};

// Rotating MOG_TOKEN requires authorizing Rohlík again (seal.ts). There is no API to read secrets.
const INFO = "rohlik-oauth-v1";
const seal = (value: Pending | Credentials, token: string, slot: string) => sealValue(value, token, INFO, slot);
async function unseal<T>(value: Sealed, token: string, slot: string): Promise<T> {
  const open = await unsealValue<T>(value, token, INFO, slot);
  if (open === undefined) throw new SignInRequired();
  return open;
}

export class Rohlik {
  private syncing: Promise<void> | null = null;
  private generation = 0;
  constructor(
    private readonly host: Dependencies,
    private readonly api = new RohlikApi(),
  ) {}

  private last() {
    return getKv<SyncStatus>(this.host.sql, statusKey) ?? {};
  }

  status() {
    const last = this.last();
    return {
      linked: !!getKv(this.host.sql, linkedKey),
      syncing: !!this.syncing,
      lastSuccess: last.success ? isoLocal(last.success) : null,
      validUntil: last.clientExpiry ? isoLocal(last.clientExpiry) : null,
      renewable: last.renewable ?? null,
      issue: last.issue ?? null,
      detail: last.detail ?? null,
    };
  }

  async connect(port: number, registered?: unknown) {
    const { sql, token, write, now } = this.host;
    const generation = this.generation;
    const { link, pending } = await this.api.authorize(now(), port, registered);
    const encrypted = await seal(pending, token, pendingKey);
    await write(() => {
      if (generation !== this.generation) throw Error("changed");
      setKv(sql, pendingKey, encrypted);
    });
    return { link, expires: isoLocal(pending.expires) };
  }

  async complete(state: string, code: string) {
    const { sql, token, write, now } = this.host;
    const stored = getKv<Sealed>(sql, pendingKey);
    if (!stored || !state || !code || state.length > 128 || code.length > 4096) return false;
    const pending = await unseal<Pending>(stored, token, pendingKey);
    if (pending.state !== state || pending.expires <= now()) return false;
    // Consume this exact one-time state before exchanging the code, even under concurrent callbacks.
    const consumed = await write(() => sql.exec("DELETE FROM kv WHERE k=? AND v=?", pendingKey, JSON.stringify(stored)).rowsWritten);
    if (!consumed) return false;
    const generation = this.generation;
    const credentials = await this.api.credentials(pending, now(), code);
    const encrypted = await seal(credentials, token, linkedKey);
    return write(() => {
      if (generation !== this.generation) return false;
      this.generation++;
      this.syncing = null;
      setKv(sql, linkedKey, encrypted);
      setKv(sql, statusKey, { clientExpiry: credentials.client.expires, renewable: !!credentials.refresh });
      return true;
    });
  }

  async disconnect() {
    const { sql, token, write } = this.host;
    const stored = await write(() => {
      this.generation++;
      this.syncing = null;
      const existing = getKv<Sealed>(sql, linkedKey);
      sql.exec("DELETE FROM kv WHERE k IN (?,?,?)", pendingKey, linkedKey, statusKey);
      return existing;
    });
    if (!stored) return { linked: false, revoked: null };
    const revoked = await unseal<Credentials>(stored, token, linkedKey)
      .then((auth) => this.api.revoke(auth))
      .catch(() => false);
    return { linked: false, revoked };
  }

  /** Demand-driven and coalesced. Failures never erase history or block a meal plan. */
  sync(force = false): Promise<void> {
    if (this.syncing) return this.syncing;
    const stored = getKv<Sealed>(this.host.sql, linkedKey);
    if (!stored) return Promise.resolve();
    const last = this.last(),
      now = this.host.now();
    const interval = force ? 15_000 : last.issue === "unavailable" ? 120_000 : ttl;
    if ((last.issue === "login" && !force) || (last.attempt && now - last.attempt < interval)) return Promise.resolve();
    const generation = this.generation;
    this.syncing = this.pull(stored, generation, now)
      .catch(async (err) => {
        const issue = err instanceof SignInRequired ? "login" : "unavailable";
        const detail = String((err as Error)?.message ?? err).slice(0, 600);
        console.error(JSON.stringify({ msg: "rohlik sync failed", issue, detail }));
        await this.host.write(() => {
          if (generation === this.generation) setKv(this.host.sql, statusKey, { ...last, attempt: now, issue, detail });
        });
      })
      .finally(() => {
        if (generation === this.generation) this.syncing = null;
      });
    return this.syncing;
  }

  private async pull(stored: Sealed, generation: number, at: number) {
    const { sql, token, write, now } = this.host;
    let auth = await unseal<Credentials>(stored, token, linkedKey);
    const renew = async () => {
      auth = await this.api.credentials(auth, now());
      const rotated = await seal(auth, token, linkedKey);
      await write(() => {
        if (generation !== this.generation) throw Error("unlinked");
        setKv(sql, linkedKey, rotated);
      });
    };
    const download = async () => {
      const read = await this.api.session(auth.access);
      const latest = pantryStats(sql).latest;
      const orders = await fetchDeliveries(read, latest ? addDays(latest, -1) : null);
      const earliest = addDays(calendarDate(now()), -30);
      const needed = new Set<number>();
      const retry = new Set(this.last().retry);
      for (const delivery of orders) {
        if (delivery.date < earliest) continue;
        const existing = new Set(
          sql
            .exec<{ sku: number }>("SELECT sku FROM grocery_lots WHERE delivery=?", delivery.key)
            .toArray()
            .map((r) => r.sku),
        );
        for (const { sku } of delivery.items) {
          if (!existing.has(sku) || retry.has(sku)) needed.add(sku);
        }
      }
      const missing = await enrich(read, orders, needed);
      return { orders, missing };
    };
    const expired = auth.expires < now() + 60_000;
    if (expired) await renew();
    const refused = (err: unknown) => {
      if (err instanceof SignInRequired) err.message += "; " + rights(auth.access);
      throw err;
    };
    const { orders, missing } = await download().catch(async (err) => {
      if (expired || !(err instanceof SignInRequired)) return refused(err);
      await renew().catch((second) => {
        if (second instanceof SignInRequired) second.message = `${err.message}; ${second.message}`;
        throw second;
      });
      return download().catch(refused);
    });
    const date = calendarDate(now());
    const batch = orders.length ? parseImport({ deliveries: orders }, date) : [];
    if (!batch) throw Error("invalid delivery");
    const changed = await write(() => {
      if (generation !== this.generation) return false;
      const result = saveDeliveries(sql, batch, now());
      setKv(sql, statusKey, {
        attempt: at,
        success: now(),
        issue: missing.length ? "labels" : undefined,
        retry: missing,
        clientExpiry: auth.client.expires,
        renewable: !!auth.refresh,
      });
      if (result.changed) this.host.changed();
      return result.changed > 0;
    });
    if (changed) this.host.notify();
  }
}
