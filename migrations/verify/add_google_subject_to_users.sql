BEGIN;
SELECT google_subject FROM public.users WHERE false;
ROLLBACK;
