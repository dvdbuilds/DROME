-- DROME database schema
-- Run in Supabase SQL Editor or via: supabase db push

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ---------------------------------------------------------------------------
-- users (profile row per auth.users)
-- ---------------------------------------------------------------------------
CREATE TABLE public.users (
  id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  email TEXT,
  timezone TEXT,
  platform TEXT,
  subscription TEXT,
  subscription_expires_at TIMESTAMPTZ,
  push_token TEXT,
  country_code TEXT,
  pricing_tier TEXT,
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  last_active_at TIMESTAMPTZ
);

-- ---------------------------------------------------------------------------
-- tasks
-- ---------------------------------------------------------------------------
CREATE TABLE public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT,
  importance TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  difficulty TEXT,
  type TEXT,
  source TEXT,
  source_task_id UUID REFERENCES public.tasks (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  due_date TIMESTAMPTZ,
  due_time TIME,
  preferred_time TEXT NOT NULL DEFAULT 'anytime',
  estimated_minutes INTEGER,
  skip_count INTEGER NOT NULL DEFAULT 0,
  open_count INTEGER NOT NULL DEFAULT 0,
  micro_steps JSONB,
  breakdown_source TEXT,
  is_actionable BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX tasks_user_id_idx ON public.tasks (user_id);
CREATE INDEX tasks_user_status_idx ON public.tasks (user_id, status);
CREATE INDEX tasks_due_date_idx ON public.tasks (user_id, due_date) WHERE due_date IS NOT NULL;

-- ---------------------------------------------------------------------------
-- rhythms
-- ---------------------------------------------------------------------------
CREATE TABLE public.rhythms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  frequency TEXT,
  scheduling_style TEXT NOT NULL DEFAULT 'fixed',
  target_frequency_count INTEGER,
  preferred_days JSONB,
  preferred_dates JSONB,
  fixed_days JSONB,
  fixed_dates JSONB,
  period_completion_count INTEGER NOT NULL DEFAULT 0,
  period_started_at TIMESTAMPTZ,
  custom_every INTEGER,
  custom_unit TEXT,
  scheduled_day INTEGER,
  scheduled_date DATE,
  scheduled_month INTEGER,
  scheduled_month_day INTEGER,
  preferred_time TEXT NOT NULL DEFAULT 'anytime',
  scheduled_time TIME,
  timed BOOLEAN NOT NULL DEFAULT FALSE,
  auto_surface BOOLEAN NOT NULL DEFAULT TRUE,
  needs_breakdown BOOLEAN NOT NULL DEFAULT FALSE,
  micro_steps JSONB,
  estimated_minutes INTEGER,
  current_streak INTEGER NOT NULL DEFAULT 0,
  longest_streak INTEGER NOT NULL DEFAULT 0,
  completion_rate REAL,
  last_completed_at TIMESTAMPTZ,
  last_completed_due_key TEXT,
  next_due_at TIMESTAMPTZ,
  streak_icon TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX rhythms_user_id_idx ON public.rhythms (user_id);
CREATE INDEX rhythms_next_due_idx ON public.rhythms (user_id, next_due_at);

-- ---------------------------------------------------------------------------
-- sessions
-- ---------------------------------------------------------------------------
CREATE TABLE public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  duration_minutes INTEGER,
  tasks_completed INTEGER NOT NULL DEFAULT 0,
  tasks_skipped INTEGER NOT NULL DEFAULT 0,
  entry_type TEXT,
  exit_type TEXT,
  momentum_peak REAL,
  hour_of_day SMALLINT,
  day_of_week SMALLINT
);

CREATE INDEX sessions_user_id_idx ON public.sessions (user_id);
CREATE INDEX sessions_started_at_idx ON public.sessions (user_id, started_at DESC);

-- ---------------------------------------------------------------------------
-- behavioral_events
-- ---------------------------------------------------------------------------
CREATE TABLE public.behavioral_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  task_id UUID REFERENCES public.tasks (id) ON DELETE SET NULL,
  task_category TEXT,
  hour_of_day SMALLINT,
  day_of_week SMALLINT,
  momentum_at_event REAL,
  consecutive_skips_at_event INTEGER,
  session_duration_at_event INTEGER,
  difficulty_level TEXT,
  synced BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX behavioral_events_user_id_idx ON public.behavioral_events (user_id);
CREATE INDEX behavioral_events_synced_idx ON public.behavioral_events (user_id, synced) WHERE synced = FALSE;

-- ---------------------------------------------------------------------------
-- behavioral_profiles (one row per user)
-- ---------------------------------------------------------------------------
CREATE TABLE public.behavioral_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.users (id) ON DELETE CASCADE,
  last_updated TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  peak_hours JSONB,
  peak_days JSONB,
  avg_session_minutes REAL,
  category_skip_rates JSONB,
  avg_skips_before_completion REAL,
  breakdown_request_rate REAL,
  preferred_step_count INTEGER,
  avg_days_between_sessions REAL,
  re_entry_success_rate REAL,
  notification_tap_rate REAL,
  best_notification_hour SMALLINT,
  momentum_avg REAL
);

-- ---------------------------------------------------------------------------
-- breakdown_cache (shared across users; read-only from client)
-- ---------------------------------------------------------------------------
CREATE TABLE public.breakdown_cache (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_category TEXT,
  task_title_normalized TEXT NOT NULL,
  micro_steps JSONB NOT NULL,
  times_served INTEGER NOT NULL DEFAULT 0,
  generated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  UNIQUE (task_category, task_title_normalized)
);

CREATE INDEX breakdown_cache_lookup_idx ON public.breakdown_cache (task_category, task_title_normalized);

-- ---------------------------------------------------------------------------
-- classification_corrections
-- ---------------------------------------------------------------------------
CREATE TABLE public.classification_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  task_title TEXT NOT NULL,
  task_title_normalized TEXT NOT NULL,
  predicted_category TEXT,
  correct_category TEXT NOT NULL,
  confidence REAL,
  implicit BOOLEAN NOT NULL DEFAULT FALSE,
  agreement_count INTEGER NOT NULL DEFAULT 1,
  synced BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX classification_corrections_user_id_idx ON public.classification_corrections (user_id);

-- ---------------------------------------------------------------------------
-- Auto-create public.users on auth signup
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, email, created_at, last_active_at)
  VALUES (NEW.id, NEW.email, NOW(), NOW())
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.behavioral_profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rhythms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.behavioral_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.behavioral_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.breakdown_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classification_corrections ENABLE ROW LEVEL SECURITY;

-- users
CREATE POLICY "users_select_own"
  ON public.users FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

CREATE POLICY "users_insert_own"
  ON public.users FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

CREATE POLICY "users_update_own"
  ON public.users FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- tasks
CREATE POLICY "tasks_select_own"
  ON public.tasks FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "tasks_insert_own"
  ON public.tasks FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "tasks_update_own"
  ON public.tasks FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "tasks_delete_own"
  ON public.tasks FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- rhythms
CREATE POLICY "rhythms_select_own"
  ON public.rhythms FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "rhythms_insert_own"
  ON public.rhythms FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "rhythms_update_own"
  ON public.rhythms FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "rhythms_delete_own"
  ON public.rhythms FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- sessions
CREATE POLICY "sessions_select_own"
  ON public.sessions FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "sessions_insert_own"
  ON public.sessions FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "sessions_update_own"
  ON public.sessions FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "sessions_delete_own"
  ON public.sessions FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- behavioral_events
CREATE POLICY "behavioral_events_select_own"
  ON public.behavioral_events FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "behavioral_events_insert_own"
  ON public.behavioral_events FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "behavioral_events_update_own"
  ON public.behavioral_events FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "behavioral_events_delete_own"
  ON public.behavioral_events FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- behavioral_profiles
CREATE POLICY "behavioral_profiles_select_own"
  ON public.behavioral_profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "behavioral_profiles_insert_own"
  ON public.behavioral_profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "behavioral_profiles_update_own"
  ON public.behavioral_profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "behavioral_profiles_delete_own"
  ON public.behavioral_profiles FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- breakdown_cache (shared read cache; client writes via service role / edge functions)
CREATE POLICY "breakdown_cache_select_authenticated"
  ON public.breakdown_cache FOR SELECT
  TO authenticated
  USING (true);

-- classification_corrections
CREATE POLICY "classification_corrections_select_own"
  ON public.classification_corrections FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "classification_corrections_insert_own"
  ON public.classification_corrections FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "classification_corrections_update_own"
  ON public.classification_corrections FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "classification_corrections_delete_own"
  ON public.classification_corrections FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
