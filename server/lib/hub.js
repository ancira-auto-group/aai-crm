// Sign-in through Ancira Auth (auth.ancira.app), the one password for every Ancira app.
//
// Turned on by setting SSO_HUB_URL and SSO_APP_KEY (the key from Ancira Auth → Apps → AAI CRM → App key).
// While they're unset, the app signs people in with its own passwords exactly as before.
//
// When on:
// - The extension's and admin page's sign-in form is unchanged, but the email and password are checked by
//   Ancira Auth (server to server). The local users row is created or updated from what Ancira Auth says:
//   name, email, role (Admin and Super Admin → 'admin', User and Manager → 'user') and rooftops.
// - Every few minutes a session is re-checked, so removing someone in Ancira Auth signs them out here.
//   Sessions from before the switch are linked to the person's Ancira account the same way, so nobody
//   has to sign in again.
// - People, roles, rooftop assignments and passwords are managed in Ancira Auth. Only the per-person AI
//   model and the developer setting (admins who see the Feedback tab) stay here.
import { sql } from './db.js';
import { HttpError } from './http.js';
import { setUserRooftops } from './rooftops.js';

const APP_ID = process.env.SSO_APP_ID || 'aai-crm';
const RECHECK_MINUTES = 5;

export function hubEnabled() {
  return Boolean(process.env.SSO_HUB_URL && process.env.SSO_APP_KEY);
}

export function hubUrl() {
  return (process.env.SSO_HUB_URL || 'https://auth.ancira.app').replace(/\/$/, '');
}

/** Links for the admin page: people are managed in Ancira Auth. personByRef + a local user id opens that person. */
export function hubLinks() {
  const app = encodeURIComponent(APP_ID);
  return {
    people: `${hubUrl()}/admin?app=${app}`,
    addPerson: `${hubUrl()}/admin/users/new?app=${app}`,
    personByRef: `${hubUrl()}/admin/users/by-ref?app=${app}&ref=`,
    account: `${hubUrl()}/account`
  };
}

export const MANAGED_BY_HUB = 'People, roles, rooftops and passwords are managed in Ancira Auth now.';

/** Answer for routes that only made sense before the switch (create user, reset password, ...) */
export function managedByHub() {
  return new HttpError(409, `${MANAGED_BY_HUB} Open ${hubLinks().people}`, 'managed_by_hub');
}

async function callHub(path, init = {}) {
  try {
    return await fetch(`${hubUrl()}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${process.env.SSO_APP_KEY}` },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store'
    });
  } catch (error) {
    console.error('Ancira Auth unreachable', error);
    throw new HttpError(503, 'The sign-in service is not responding. Please try again in a minute.', 'hub_unavailable');
  }
}

/** Check an email (or username) and password with Ancira Auth. Returns the person or throws 401/403/423. */
export async function hubSignIn(login, password) {
  const res = await callHub('/api/apps/sign-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password })
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.person) {
    return data.person;
  }
  if (res.status === 401 || res.status === 403) {
    const status = data.reason === 'locked' ? 423 : res.status;
    throw new HttpError(status, data.error || 'Incorrect email or password', data.reason === 'no_access' ? 'no_access' : undefined);
  }
  console.error('Ancira Auth sign-in failed', res.status, data);
  throw new HttpError(503, 'The sign-in service had a problem. Please try again in a minute.', 'hub_unavailable');
}

/** The person's current access, by Ancira id or this app's user id. null = no longer allowed. Throws if unreachable. */
export async function hubPerson({ id, ref }) {
  const params = new URLSearchParams(id ? { id } : { ref: String(ref) });
  const res = await callHub(`/api/apps/person?${params}`);
  if (res.status === 404) {
    return null;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.person) {
    console.error('Ancira Auth lookup failed', res.status, data);
    throw new HttpError(503, 'The sign-in service had a problem.', 'hub_unavailable');
  }
  return data.person;
}

const localRole = (role) => (role === 'admin' || role === 'super_admin' ? 'admin' : 'user');

/**
 * Create or update the local users row for a person from Ancira Auth and return its id.
 * Matches by Ancira id, then by this app's id (people imported from here), then by email.
 */
export async function syncLocalUser(person) {
  const email = person.email ? person.email.toLowerCase() : null;
  const role = localRole(person.role);
  const name = (person.name || '').slice(0, 100);

  let [row] = await sql`SELECT id FROM users WHERE hub_id = ${person.id}`;
  if (!row && person.ref && /^\d+$/.test(person.ref)) {
    [row] = await sql`SELECT id FROM users WHERE id = ${Number(person.ref)} AND hub_id IS NULL`;
  }
  if (!row && email) {
    [row] = await sql`SELECT id FROM users WHERE email = ${email} AND hub_id IS NULL`;
  }

  let userId;
  if (row) {
    userId = row.id;
    await sql`
      UPDATE users SET
        hub_id = ${person.id}, name = ${name}, role = ${role}, active = true,
        is_developer = CASE WHEN ${role} = 'admin' THEN is_developer ELSE false END,
        must_change_password = false, failed_logins = 0, locked_until = NULL,
        email = CASE WHEN ${email}::text IS NOT NULL
                      AND NOT EXISTS (SELECT 1 FROM users o WHERE o.email = ${email} AND o.id <> ${userId})
                     THEN ${email} ELSE email END
      WHERE id = ${userId}`;
  } else {
    if (!email) {
      throw new HttpError(403, 'Your Ancira account needs an email address to use AAI for CRM. Ask your manager to add one.');
    }
    [row] = await sql`
      INSERT INTO users (email, name, role, password_hash, must_change_password, hub_id)
      VALUES (${email}, ${name}, ${role}, 'ancira-auth', false, ${person.id})
      RETURNING id`;
    userId = row.id;
  }

  // Users and Managers get exactly their rooftops from Ancira Auth. Admins see every rooftop there,
  // so their local rooftops (used only to attribute their own usage) are left as they are.
  if (Array.isArray(person.locations)) {
    const ids = person.locations.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    const existing = ids.length ? (await sql`SELECT id FROM rooftops WHERE id = ANY(${ids}::int[])`).map((r) => r.id) : [];
    await setUserRooftops(userId, existing);
  }
  return userId;
}

/** True if this session's access should be checked with Ancira Auth again. */
export function needsRecheck(checkedAt) {
  return !checkedAt || Date.now() - new Date(checkedAt).getTime() > RECHECK_MINUTES * 60 * 1000;
}
