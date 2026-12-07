-- =============================================================================
-- Migration: 20261207000002_moolre_payments.sql
-- Description: Switch payment gateway tracking on SamTill commerce/billing
--              tables from Paystack to Moolre while preserving all existing
--              orders, subscriptions, entitlements, and audit history.
-- =============================================================================

BEGIN;

-- 1. Add Moolre columns on public.commerce_orders (unified project schema)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'commerce_orders'
  ) THEN
    ALTER TABLE public.commerce_orders
      ADD COLUMN IF NOT EXISTS payment_provider TEXT NOT NULL DEFAULT 'moolre',
      ADD COLUMN IF NOT EXISTS moolre_transaction_id TEXT,
      ADD COLUMN IF NOT EXISTS moolre_authorization_url TEXT;

    CREATE UNIQUE INDEX IF NOT EXISTS commerce_orders_moolre_tx_uidx
      ON public.commerce_orders (moolre_transaction_id)
      WHERE moolre_transaction_id IS NOT NULL;
  END IF;
END $$;

-- 2. Allow 'moolre_webhook' in public.commerce_webhook_events.source
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'commerce_webhook_events'
  ) THEN
    ALTER TABLE public.commerce_webhook_events
      DROP CONSTRAINT IF EXISTS commerce_webhook_events_source_check;

    ALTER TABLE public.commerce_webhook_events
      ADD CONSTRAINT commerce_webhook_events_source_check
      CHECK (source IN ('moolre_webhook', 'paystack_webhook', 'transaction_verify'));
  END IF;
END $$;

-- 3. Add Moolre columns on public.orders (standalone / 20261115000001 schema)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'orders'
  ) THEN
    ALTER TABLE public.orders
      ADD COLUMN IF NOT EXISTS payment_provider TEXT NOT NULL DEFAULT 'moolre',
      ADD COLUMN IF NOT EXISTS moolre_transaction_id TEXT,
      ADD COLUMN IF NOT EXISTS moolre_authorization_url TEXT;

    CREATE UNIQUE INDEX IF NOT EXISTS orders_moolre_tx_uidx
      ON public.orders (moolre_transaction_id)
      WHERE moolre_transaction_id IS NOT NULL;
  END IF;
END $$;

-- 4. Allow 'moolre_webhook' in public.webhook_events.source
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'webhook_events'
  ) THEN
    ALTER TABLE public.webhook_events
      DROP CONSTRAINT IF EXISTS webhook_events_source_check;

    ALTER TABLE public.webhook_events
      ADD CONSTRAINT webhook_events_source_check
      CHECK (source IN ('moolre_webhook', 'paystack_webhook', 'transaction_verify'));
  END IF;
END $$;

COMMIT;
