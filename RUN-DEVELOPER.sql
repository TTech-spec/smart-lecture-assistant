-- RUN-DEVELOPER.sql — run this whole file once in Supabase → SQL Editor.
-- Part 1 sets up developer logins. Part 2 creates the developer account:
-- edit the email and password lines near the bottom (search for '←') first.

-- ============================================================
-- Attendly — Separate developer login  (-- developer-access v1)
-- Run in: Supabase Dashboard → SQL Editor. Safe to run more than once.
--
-- Before this file, "Developer access" in the setup wizard only saved an
-- email; the developer still had to be added to the lecturers table by hand
-- and then had exactly the same account type as the lecturer.
--
-- After this file:
--   • The lecturer (admin) keeps their own login.
--   • The developer has a separate login with their own email + password.
--     They create it on the admin sign-in page ("Developer? Create your login")
--     or the lecturer creates it in Supabase → Authentication → Users.
--   • The developer can only open the dashboard while the lecturer has
--     "Developer access" switched ON and their email entered. Switching it
--     off locks the developer out immediately.
--   • Only a lecturer can change the developer-access setting — a developer
--     cannot grant or extend their own access.
-- ============================================================

-- 1. Roles on the allow-list -------------------------------------------------
alter table lecturers add column if not exists role text not null default 'lecturer';
alter table lecturers drop constraint if exists lecturers_role_check;
alter table lecturers add constraint lecturers_role_check check (role in ('lecturer', 'developer'));

create table if not exists dashboard_preferences (
  id                  text primary key default 'default',
  theme_id            text not null default 'default',
  dev_access_enabled  boolean not null default false,
  dev_access_email    text default null,
  updated_at          timestamptz not null default now()
);
insert into dashboard_preferences (id) values ('default') on conflict (id) do nothing;

-- 2. Who may open the dashboard ---------------------------------------------
-- A lecturer on the allow-list, or the developer whose email the lecturer
-- entered while developer access is switched on.
create or replace function is_developer()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.dev_access_enabled
       and p.dev_access_email is not null
       and lower(p.dev_access_email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    from dashboard_preferences p where p.id = 'default'
  ), false)
  or (
    -- developer created directly in Supabase (developer-account.sql); still
    -- switched off by the lecturer's Developer access toggle
    exists (select 1 from lecturers where user_id = auth.uid() and role = 'developer')
    and coalesce((select p.dev_access_enabled from dashboard_preferences p where p.id = 'default'), false)
  );
$$;
revoke all on function is_developer() from public;
grant execute on function is_developer() to anon, authenticated;

create or replace function is_lecturer()
returns boolean language sql stable security definer set search_path = public as $$
  -- developer-access v1
  select exists (select 1 from lecturers where user_id = auth.uid() and role = 'lecturer')
      or (auth.uid() is not null and is_developer());
$$;
revoke all on function is_lecturer() from public;
grant execute on function is_lecturer() to anon, authenticated;

-- 'lecturer', 'developer' or null — what the signed-in account is.
create or replace function my_admin_role()
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from lecturers where user_id = auth.uid() and role = 'lecturer') then 'lecturer'
    when auth.uid() is not null and is_developer() then 'developer'
    else null end;
$$;
revoke all on function my_admin_role() from public;
grant execute on function my_admin_role() to anon, authenticated;

-- 3. Only a lecturer changes the developer-access setting --------------------
create or replace function set_developer_access(p_enabled boolean, p_email text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_exists boolean;
begin
  if not exists (select 1 from lecturers where user_id = auth.uid() and role = 'lecturer') then
    raise exception 'not_lecturer' using hint = 'Only the lecturer can change developer access.';
  end if;
  if p_enabled and v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'bad_email';
  end if;
  if v_email is not null and exists (select 1 from lecturers l join auth.users u on u.id = l.user_id
                                      where l.role = 'lecturer' and lower(u.email) = v_email) then
    raise exception 'is_lecturer_email' using hint = 'That is a lecturer account already.';
  end if;

  insert into dashboard_preferences (id, dev_access_enabled, dev_access_email, updated_at)
  values ('default', p_enabled, coalesce(v_email, (select dev_access_email from dashboard_preferences where id = 'default')), now())
  on conflict (id) do update
    set dev_access_enabled = excluded.dev_access_enabled,
        dev_access_email   = excluded.dev_access_email,
        updated_at         = now();

  select dev_access_email into v_email from dashboard_preferences where id = 'default';
  select exists (select 1 from auth.users where lower(email) = coalesce(v_email, '')) into v_exists;
  return jsonb_build_object('enabled', p_enabled, 'email', v_email, 'accountExists', v_exists);
end $$;
revoke all on function set_developer_access(boolean, text) from public;
grant execute on function set_developer_access(boolean, text) to authenticated;

-- The sign-in page asks this before letting a developer create their login.
create or replace function developer_signup_allowed(p_email text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.dev_access_enabled and lower(p.dev_access_email) = lower(trim(p_email))
    from dashboard_preferences p where p.id = 'default'), false)
  and not exists (select 1 from auth.users where lower(email) = lower(trim(p_email)));
$$;
revoke all on function developer_signup_allowed(text) from public;
grant execute on function developer_signup_allowed(text) to anon, authenticated;

-- 4. Lock the table so the app key cannot flip the setting directly ---------
alter table dashboard_preferences enable row level security;
drop policy if exists prefs_read on dashboard_preferences;
drop policy if exists prefs_write on dashboard_preferences;
create policy prefs_read  on dashboard_preferences for select to anon, authenticated using (true);
create policy prefs_write on dashboard_preferences for all to authenticated using (is_lecturer()) with check (is_lecturer());

create or replace function dashboard_preferences_guard()
returns trigger language plpgsql as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.dev_access_enabled := false; new.dev_access_email := null;
    elsif new.dev_access_enabled is distinct from old.dev_access_enabled
       or new.dev_access_email   is distinct from old.dev_access_email then
      raise exception 'use_set_developer_access' using hint = 'Developer access changes only through set_developer_access().';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists dashboard_preferences_guard on dashboard_preferences;
create trigger dashboard_preferences_guard before insert or update on dashboard_preferences
  for each row execute function dashboard_preferences_guard();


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
