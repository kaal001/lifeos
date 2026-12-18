-- Store semester-by-semester prior GPA history without replacing the legacy aggregate fields.
-- Existing previous_cgpa and completed_credits remain maintained by the application
-- for backwards compatibility with the Analytics workspace and older clients.
ALTER TABLE public.academic_settings
  ADD COLUMN IF NOT EXISTS previous_semesters jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.academic_settings
  DROP CONSTRAINT IF EXISTS academic_settings_previous_semesters_is_array;

ALTER TABLE public.academic_settings
  ADD CONSTRAINT academic_settings_previous_semesters_is_array
  CHECK (jsonb_typeof(previous_semesters) = 'array');
