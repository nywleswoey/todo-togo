import type { Queryable } from "../db";

export interface CalendarGrant {
  refreshToken: string;
  accountEmail: string | null;
}

interface GrantRow {
  refresh_token: string;
  account_email: string | null;
}

export async function getCalendarGrant(
  db: Queryable,
): Promise<CalendarGrant | null> {
  const { rows } = await db.query<GrantRow>(
    `SELECT refresh_token, account_email FROM calendar_grant WHERE id = 1`,
  );
  const row = rows[0];
  if (!row) return null;
  return { refreshToken: row.refresh_token, accountEmail: row.account_email };
}

export async function saveCalendarGrant(
  db: Queryable,
  grant: CalendarGrant,
): Promise<void> {
  await db.query(
    `INSERT INTO calendar_grant (id, refresh_token, account_email)
     VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE
       SET refresh_token = EXCLUDED.refresh_token,
           account_email = EXCLUDED.account_email,
           connected_at = now()`,
    [grant.refreshToken, grant.accountEmail],
  );
}
