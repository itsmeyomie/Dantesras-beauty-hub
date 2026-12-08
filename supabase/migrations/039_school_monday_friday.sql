-- The school runs Monday to Friday (no Saturday, no Sunday). Until now Saturday counted as a school day,
-- so a student who did not come on a Saturday was marked absent. Past days that already have a mark are kept as they are.
create or replace function school_day_ok(d date) returns boolean language sql immutable as $$ select extract(isodow from d) <= 5 $$;
