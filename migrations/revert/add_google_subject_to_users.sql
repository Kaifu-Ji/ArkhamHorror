BEGIN;
ALTER TABLE public.users DROP COLUMN google_subject;
COMMIT;
