-- Add optional receipt photo and submitter name columns to public.expenses
-- and publish public.expenses on supabase_realtime so mobile QR expense
-- submissions arrive in the Owner Expenses Dashboard instantaneously.

BEGIN;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS receipt_image_url TEXT,
  ADD COLUMN IF NOT EXISTS recorded_by_name TEXT;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'expenses'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.expenses;
  END IF;
END $$;

COMMIT;
