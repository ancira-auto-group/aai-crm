import { sql } from './db.js';
import { HttpError } from './http.js';

// Reports group days and months in this time zone
export const REPORT_TIMEZONE = process.env.REPORT_TIMEZONE || 'America/Chicago';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function localDate(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: REPORT_TIMEZONE }).format(date); // YYYY-MM-DD
}

/** Default range: first of this month through today, in the report time zone */
export function parseRange(searchParams) {
  const today = localDate(new Date());
  const from = searchParams.get('from') || `${today.slice(0, 8)}01`;
  const to = searchParams.get('to') || today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    throw new HttpError(400, 'Invalid date range');
  }
  return { from, to };
}

/**
 * Usage totals for an inclusive local-date range, broken down by rooftop, user and day.
 * Cancelled and failed requests are counted separately and excluded from token and cost totals
 * (they are near zero anyway). English previews (mode 'translate') add to tokens and cost but aren't
 * counted as requests: they belong to the Enhance/Reply request they were made for. HomeNet vehicle-feature
 * lookups (mode 'features') are requests of their own.
 */
export async function usageReport({ from, to }) {
  const tz = REPORT_TIMEZONE;

  const [totals] = await sql`
    SELECT count(*) FILTER (WHERE e.status = 'ok' AND e.mode <> 'translate')::int AS requests,
           count(*) FILTER (WHERE e.status <> 'ok' AND e.mode <> 'translate')::int AS failed,
           coalesce(sum(e.input_tokens), 0)::bigint AS input_tokens,
           coalesce(sum(e.output_tokens), 0)::bigint AS output_tokens,
           coalesce(sum(e.cost_usd), 0)::float AS cost_usd,
           count(DISTINCT e.user_id)::int AS active_users,
           count(o.request_id) FILTER (WHERE o.outcome = 'used')::int AS used,
           count(o.request_id) FILTER (WHERE o.outcome = 'used' AND o.edited)::int AS edited,
           count(o.request_id) FILTER (WHERE o.outcome = 'discarded')::int AS discarded,
           count(o.request_id) FILTER (WHERE o.rating = 1)::int AS thumbs_up,
           count(o.request_id) FILTER (WHERE o.rating = -1)::int AS thumbs_down
    FROM usage_events e
    LEFT JOIN result_outcomes o ON o.request_id = e.request_id
    WHERE (e.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date`;

  // Requests made before 3.3.1 by people at several rooftops were split evenly (usage_event_rooftops.share),
  // so their sums can be fractional. Counts are rounded to whole numbers for the report, so rooftop rows can
  // differ from the overall totals by a request or so; cost is not rounded.
  const byRooftop = await sql`
    SELECT * FROM (
      SELECT r.id AS rooftop_id, r.name AS rooftop,
             round(coalesce(sum(s.share) FILTER (WHERE e.status = 'ok' AND e.mode <> 'translate'), 0))::int AS requests,
             round(coalesce(sum(s.share) FILTER (WHERE e.status = 'ok' AND e.mode = 'enhance'), 0))::int AS enhance,
             round(coalesce(sum(s.share) FILTER (WHERE e.status = 'ok' AND e.mode = 'response'), 0))::int AS response,
             round(coalesce(sum(s.share) FILTER (WHERE e.status = 'ok' AND e.mode = 'features'), 0))::int AS features,
             round(coalesce(sum((e.input_tokens + e.output_tokens) * s.share), 0))::bigint AS tokens,
             coalesce(sum(e.cost_usd * s.share), 0)::float AS cost_usd,
             count(DISTINCT e.user_id)::int AS active_users,
             round(coalesce(sum(s.share) FILTER (WHERE o.outcome = 'used'), 0))::int AS used,
             round(coalesce(sum(s.share) FILTER (WHERE o.outcome = 'discarded'), 0))::int AS discarded,
             round(coalesce(sum(s.share) FILTER (WHERE o.rating = 1), 0))::int AS thumbs_up,
             round(coalesce(sum(s.share) FILTER (WHERE o.rating = -1), 0))::int AS thumbs_down
      FROM usage_event_rooftops s
      JOIN usage_events e ON e.id = s.event_id
      JOIN rooftops r ON r.id = s.rooftop_id
      LEFT JOIN result_outcomes o ON o.request_id = e.request_id
      WHERE (e.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
      GROUP BY r.id, r.name

      UNION ALL

      -- Requests from users with no active rooftop (e.g. admins)
      SELECT NULL, 'Unassigned',
             count(*) FILTER (WHERE e.status = 'ok' AND e.mode <> 'translate')::int,
             count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'enhance')::int,
             count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'response')::int,
             count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'features')::int,
             coalesce(sum(e.input_tokens + e.output_tokens), 0)::bigint,
             coalesce(sum(e.cost_usd), 0)::float,
             count(DISTINCT e.user_id)::int,
             count(o.request_id) FILTER (WHERE o.outcome = 'used')::int,
             count(o.request_id) FILTER (WHERE o.outcome = 'discarded')::int,
             count(o.request_id) FILTER (WHERE o.rating = 1)::int,
             count(o.request_id) FILTER (WHERE o.rating = -1)::int
      FROM usage_events e
      LEFT JOIN result_outcomes o ON o.request_id = e.request_id
      WHERE (e.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
        AND NOT EXISTS (SELECT 1 FROM usage_event_rooftops s WHERE s.event_id = e.id)
      HAVING count(*) > 0
    ) rows
    ORDER BY requests DESC, rooftop`;

  // One row per user with their full totals; rooftops lists every rooftop their requests counted toward
  const byUser = await sql`
    SELECT e.user_id, coalesce(u.name, '') AS name, coalesce(u.email, '(deleted user)') AS email,
           coalesce((
             SELECT array_agg(DISTINCT r.name ORDER BY r.name)
             FROM usage_events e2
             JOIN usage_event_rooftops s ON s.event_id = e2.id
             JOIN rooftops r ON r.id = s.rooftop_id
             WHERE e2.user_id IS NOT DISTINCT FROM e.user_id
               AND (e2.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
           ), ARRAY[]::text[]) AS rooftops,
           count(*) FILTER (WHERE e.status = 'ok' AND e.mode <> 'translate')::int AS requests,
           count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'enhance')::int AS enhance,
           count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'response')::int AS response,
           count(*) FILTER (WHERE e.status = 'ok' AND e.mode = 'features')::int AS features,
           coalesce(sum(e.input_tokens + e.output_tokens), 0)::bigint AS tokens,
           coalesce(sum(e.cost_usd), 0)::float AS cost_usd,
           max(e.created_at) AS last_used,
           count(o.request_id) FILTER (WHERE o.outcome = 'used')::int AS used,
           count(o.request_id) FILTER (WHERE o.outcome = 'discarded')::int AS discarded,
           count(o.request_id) FILTER (WHERE o.rating = 1)::int AS thumbs_up,
           count(o.request_id) FILTER (WHERE o.rating = -1)::int AS thumbs_down
    FROM usage_events e
    LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN result_outcomes o ON o.request_id = e.request_id
    WHERE (e.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY e.user_id, u.name, u.email
    ORDER BY requests DESC`;

  const byDay = await sql`
    SELECT to_char((created_at AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS day,
           count(*) FILTER (WHERE status = 'ok' AND mode <> 'translate')::int AS requests,
           coalesce(sum(cost_usd), 0)::float AS cost_usd
    FROM usage_events
    WHERE (created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1 ORDER BY 1`;

  // bigint comes back as a string; these totals fit comfortably in a JS number
  const num = (rows, key) => rows.forEach((row) => { row[key] = Number(row[key]); });
  num([totals], 'input_tokens');
  num([totals], 'output_tokens');
  num(byUser, 'tokens');
  num(byRooftop, 'tokens');

  // How each button's results fare (only requests from extension 3.3.0+, which report a variant)
  const byVariant = await sql`
    SELECT e.variant, e.mode,
           count(*) FILTER (WHERE e.status = 'ok' AND e.mode <> 'translate')::int AS requests,
           count(o.request_id) FILTER (WHERE o.outcome = 'used')::int AS used,
           count(o.request_id) FILTER (WHERE o.outcome = 'used' AND o.edited)::int AS edited,
           count(o.request_id) FILTER (WHERE o.outcome = 'discarded')::int AS discarded,
           count(o.request_id) FILTER (WHERE o.rating = 1)::int AS thumbs_up,
           count(o.request_id) FILTER (WHERE o.rating = -1)::int AS thumbs_down
    FROM usage_events e
    LEFT JOIN result_outcomes o ON o.request_id = e.request_id
    WHERE (e.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
      AND e.variant IS NOT NULL
    GROUP BY e.variant, e.mode
    ORDER BY requests DESC`;

  return { from, to, timezone: tz, totals, byRooftop, byUser, byDay, byVariant };
}

/** One user's successful requests and estimated cost so far this month (report time zone) */
export async function userMonthUsage(userId) {
  const tz = REPORT_TIMEZONE;
  const [usage] = await sql`
    SELECT count(*) FILTER (WHERE mode <> 'translate')::int AS requests, coalesce(sum(cost_usd), 0)::float AS cost_usd
    FROM usage_events
    WHERE user_id = ${userId} AND status = 'ok'
      AND created_at >= (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})`;
  return usage;
}
