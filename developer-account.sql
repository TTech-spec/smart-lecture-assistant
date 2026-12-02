-- ============================================================
-- Attendly — Create the developer account directly in Supabase
-- Run in: Supabase Dashboard → SQL Editor, AFTER developer-access.sql.
--
-- 1. Put the developer's email and a NEW password in the two lines below.
--    (Don't reuse a password that was ever typed into a chat or message.)
-- 2. Run the whole file. It creates the login if it doesn't exist and marks
--    it as a developer. The lecturer's own login is untouched.
--
-- The developer then signs in at:  https://<your-app>/admin/developer
-- ============================================================
do $$
declare
  v_email    text := lower('developer@example.com');   -- ← developer email
  v_password text := 'CHANGE-ME-strong-password';      -- ← developer password
  v_id uuid;
begin
  select id into v_id from auth.users where lower(email) = v_email;

  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at, confirmation_token, recovery_token,
      email_change, email_change_token_new, email_change_token_current
    ) values (
      '00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated',
      v_email, extensions.crypt(v_password, extensions.gen_salt('bf')),
      now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
      now(), now(), '', '', '', '', ''
    );
    insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_id, v_id::text, 'email',
            jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
            now(), now(), now());
  else
    -- Account already exists: set the password given above
    update auth.users
       set encrypted_password = extensions.crypt(v_password, extensions.gen_salt('bf')),
           email_confirmed_at = coalesce(email_confirmed_at, now()),
           updated_at = now()
     where id = v_id;
  end if;

  -- Mark it as the developer (never downgrades a lecturer)
  insert into lecturers (user_id, role) values (v_id, 'developer')
  on conflict (user_id) do nothing;

  -- Also record it as the developer email so the lecturer sees it in the wizard
  insert into dashboard_preferences (id, dev_access_enabled, dev_access_email)
  values ('default', true, v_email)
  on conflict (id) do update set dev_access_enabled = true, dev_access_email = excluded.dev_access_email, updated_at = now();
end $$;

-- Check: every login that can open the dashboard and what it is
select u.email, l.role, l.created_at
from lecturers l join auth.users u on u.id = l.user_id
order by l.role, l.created_at;

-- To remove the developer later:
-- delete from lecturers where role = 'developer';
-- delete from auth.users where lower(email) = 'developer@example.com';
