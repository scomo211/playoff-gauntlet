-- ============================================================
-- Phase lock test — safe to run: it ends with an error on purpose,
-- which shows the results and throws away every change it made.
-- Pretends to be a regular (non-admin) owner, Ryan Hossick, and tries
-- a series of contract edits, then shows which were allowed or blocked.
--   Contract A: Nico Collins (2026 auction pick, non-rookie)
--   Contract B: Chase Brown  (signed before 2026)
-- ============================================================
BEGIN;

CREATE TEMP TABLE phase_lock_test (step INT, test TEXT, expected TEXT, result TEXT) ON COMMIT DROP;
GRANT ALL ON phase_lock_test TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"21f088c8-14a4-4a72-be07-7e50ac2bfe70","role":"authenticated"}', true);

DO $$
DECLARE n INT;
BEGIN
  -- 1. Salary is never owner-editable
  BEGIN
    UPDATE salarycap_contracts SET salary = salary + 1 WHERE id = '1e353e30-ac93-4dd5-9b42-f422c056604f';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (1, 'Change salary', 'blocked', 'ALLOWED (' || n || ' row)');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (1, 'Change salary', 'blocked', 'blocked: ' || SQLERRM);
  END;

  -- 2. Valid length on this year's auction pick during post_draft
  BEGIN
    UPDATE salarycap_contracts SET years_total = 3, years_remaining = 3 WHERE id = '1e353e30-ac93-4dd5-9b42-f422c056604f';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (2, 'Set 2026 pick to 3 years (post_draft)', 'allowed, 1 row', 'allowed, ' || n || ' row');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (2, 'Set 2026 pick to 3 years (post_draft)', 'allowed, 1 row', 'blocked: ' || SQLERRM);
  END;

  -- 3. Invalid length (4 years is never an option)
  BEGIN
    UPDATE salarycap_contracts SET years_total = 4, years_remaining = 4 WHERE id = '1e353e30-ac93-4dd5-9b42-f422c056604f';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (3, 'Set 2026 pick to 4 years', 'blocked', 'ALLOWED (' || n || ' row)');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (3, 'Set 2026 pick to 4 years', 'blocked', 'blocked: ' || SQLERRM);
  END;

  -- 4. Older contracts can't have their length changed
  BEGIN
    UPDATE salarycap_contracts SET years_total = 3, years_remaining = 3 WHERE id = '7de69fe3-d3be-4a7a-9e53-860cb96c54f9';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (4, 'Change length of pre-2026 contract', 'blocked', 'ALLOWED (' || n || ' row)');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (4, 'Change length of pre-2026 contract', 'blocked', 'blocked: ' || SQLERRM);
  END;

  -- 5. Keep/cut decisions are closed outside the offseason
  BEGIN
    UPDATE salarycap_contracts SET offseason_decision = 'cut' WHERE id = '7de69fe3-d3be-4a7a-9e53-860cb96c54f9';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (5, 'Mark player as cut', 'blocked', 'ALLOWED (' || n || ' row)');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (5, 'Mark player as cut', 'blocked', 'blocked: ' || SQLERRM);
  END;

  -- 6. Owner can't change the league phase
  BEGIN
    UPDATE salarycap_settings SET league_phase = 'in_season' WHERE id = 1;
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (6, 'Owner changes league phase', 'no rows changed', n || ' rows changed');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (6, 'Owner changes league phase', 'no rows changed', 'blocked: ' || SQLERRM);
  END;
END $$;

-- 7. Commissioner moves to in_season (temporarily, rolled back), then owner retries a length change
RESET ROLE;
UPDATE salarycap_settings SET league_phase = 'in_season' WHERE id = 1;
INSERT INTO phase_lock_test
  SELECT 7, 'Phase change is logged', '1 new history row', count(*) || ' new history row'
  FROM salarycap_phase_history WHERE to_phase = 'in_season';
SET LOCAL ROLE authenticated;

DO $$
DECLARE n INT;
BEGIN
  BEGIN
    UPDATE salarycap_contracts SET years_total = 1, years_remaining = 1 WHERE id = '1e353e30-ac93-4dd5-9b42-f422c056604f';
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO phase_lock_test VALUES (8, 'Set 2026 pick length (in_season)', 'blocked', 'ALLOWED (' || n || ' row)');
  EXCEPTION WHEN others THEN
    INSERT INTO phase_lock_test VALUES (8, 'Set 2026 pick length (in_season)', 'blocked', 'blocked: ' || SQLERRM);
  END;
END $$;

RESET ROLE;

-- Show results by raising them as an error: the editor displays the message,
-- and the error aborts the transaction so nothing above is saved.
DO $$
DECLARE r TEXT;
BEGIN
  SELECT string_agg(step || '. ' || test || '  →  expected: ' || expected || '  |  got: ' || result, E'\n' ORDER BY step)
  INTO r FROM phase_lock_test;
  RAISE EXCEPTION E'PHASE LOCK TEST RESULTS (nothing was saved):\n%', r;
END $$;
