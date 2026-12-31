-- Dry run unless the operator supplies the current server UUID as apply_to.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SELECT server_id AS identity FROM nodeira_pilot.feed WHERE account_id='00000000-0000-0000-0000-000000000001' \gset
\echo Server :identity
CREATE TEMP TABLE eligible ON COMMIT DROP AS
  SELECT account_id,seq FROM (
    SELECT account_id,seq,created_at,row_number() OVER (PARTITION BY account_id,id ORDER BY seq DESC) AS ordinal
    FROM nodeira_pilot.versions
  ) ranked
  WHERE ordinal > 50 AND created_at < now() - interval '30 days'
  ORDER BY seq LIMIT 10000;
SELECT count(*) AS eligible_revisions FROM eligible;
\if :{?apply_to}
  SELECT :'apply_to'::uuid = :'identity'::uuid AS confirmed \gset
  \if :confirmed
    DELETE FROM nodeira_pilot.versions v USING eligible e WHERE v.account_id=e.account_id AND v.seq=e.seq;
    COMMIT;
  \else
    ROLLBACK;
    \echo Wrong server. No revisions removed.
  \endif
\else
  ROLLBACK;
  \echo Preview only. No revisions removed.
\endif
