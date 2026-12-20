import { and, asc, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { users } from "./db/schema.ts";
import type { User } from "./sessions.ts";

/**
 * People: the Users Calendar knows, because they have opened it at least
 * once (there is no Hub directory). Used to find someone to share with or
 * invite.
 */
export interface People {
  /** Others whose username starts with `query` (any case), alphabetically; at most `limit`. */
  search(user: User, query: string, limit?: number): Promise<Person[]>;
}

export interface Person {
  sub: string;
  username: string;
}

export function createPeople(db: NodePgDatabase): People {
  return {
    async search(user, query, limit = 10) {
      const q = query.trim();
      if (q === "") return [];
      // LIKE's wildcards in the query are literal.
      const prefix = `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return db
        .select({ sub: users.sub, username: users.username })
        .from(users)
        .where(and(ne(users.sub, user.sub), sql`${users.username} ilike ${prefix}`))
        .orderBy(sql`lower(${users.username})`, asc(users.username), asc(users.sub))
        .limit(limit);
    },
  };
}
