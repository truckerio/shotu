set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A running worker may finish while paused. Its output stays private until
-- resume has checked the caller's current permissions and published it.
alter table ask_runs
  add column if not exists held_outcome jsonb,
  drop constraint if exists ask_runs_status_check;
alter table ask_runs add constraint ask_runs_status_check check (
  status in ('queued','working','paused','needs_clarification','complete','partially_complete','failed','cancelled')
) not valid;
alter table ask_runs validate constraint ask_runs_status_check;
