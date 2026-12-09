
-- ============================================================
-- LifeOS Security Remediation
-- SEC-D5-004: Update-time timestamp manipulation
-- SEC-D5-005: Create-time mass assignment
--
-- Restrict authenticated users to application-required fields.
-- Preserve existing SELECT, DELETE and RLS policies.
-- ============================================================

-- 1. Remove broad table-level INSERT and UPDATE permissions.
REVOKE INSERT, UPDATE
ON TABLE public.tasks
FROM authenticated;

-- 2. Allow only application-required INSERT properties.
-- id and completed use their database defaults.
GRANT INSERT (
    user_id,
    title,
    priority,
    task_date
)
ON TABLE public.tasks
TO authenticated;

-- 3. Allow only legitimate application UPDATE properties.
GRANT UPDATE (
    title,
    priority,
    task_date,
    completed
)
ON TABLE public.tasks
TO authenticated;

-- 4. Harden the completion timestamp trigger.
-- Never trust a client-supplied completed_at value.

CREATE OR REPLACE FUNCTION public.sync_task_completion_timestamp()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.completed THEN
            NEW.completed_at := now();
        ELSE
            NEW.completed_at := NULL;
        END IF;

    ELSIF NEW.completed IS DISTINCT FROM OLD.completed THEN
        IF NEW.completed THEN
            NEW.completed_at := now();
        ELSE
            NEW.completed_at := NULL;
        END IF;

    ELSE
        -- Preserve the original timestamp when the completion
        -- state has not changed.
        NEW.completed_at := OLD.completed_at;
    END IF;

    RETURN NEW;
END;
$function$;
