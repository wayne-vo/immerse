/**
 * The signed-in user of the current request (or background job). Set by the auth middleware and by the
 * finalize queue, read wherever per-user data is needed (Immich connection, recipes, presets).
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface User {
  id: number;
  username: string;
  isAdmin: boolean;
}

const als = new AsyncLocalStorage<User>();

export const runAs = <T>(user: User, fn: () => T) => als.run(user, fn);

export function currentUser(): User {
  const u = als.getStore();
  if (!u) throw new Error("Kein angemeldeter Benutzer");
  return u;
}

export const uid = () => currentUser().id;
