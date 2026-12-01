BEGIN;
ALTER TABLE public.users ADD COLUMN google_subject text UNIQUE;
COMMIT;
