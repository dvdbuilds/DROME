-- Integrations table (referenced by account deletion flow)
CREATE TABLE IF NOT EXISTS public.integrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_id TEXT,
  config JSONB,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS integrations_user_id_idx ON public.integrations (user_id);

ALTER TABLE public.integrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "integrations_select_own"
  ON public.integrations FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "integrations_insert_own"
  ON public.integrations FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "integrations_update_own"
  ON public.integrations FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "integrations_delete_own"
  ON public.integrations FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- Allow users to remove their own breakdown_cache contributions
CREATE POLICY "breakdown_cache_delete_own_contributions"
  ON public.breakdown_cache FOR DELETE
  TO authenticated
  USING (generated_by = auth.uid()::text);

-- Allow users to delete their profile row during account deletion
CREATE POLICY "users_delete_own"
  ON public.users FOR DELETE
  TO authenticated
  USING (auth.uid() = id);

-- Final step: remove auth.users row (requires SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.delete_auth_user()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  DELETE FROM auth.users WHERE id = uid;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_auth_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_auth_user() TO authenticated;
