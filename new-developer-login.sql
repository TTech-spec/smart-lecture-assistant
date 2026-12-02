-- New developer / admin login for Attendly
-- ---------------------------------------------------------------
-- Step 1 (Supabase dashboard, not SQL):
--   Authentication → Users → "Add user" → "Create new user"
--   Email:    the new developer email (example: attendly.dev@gmail.com)
--   Password: choose a strong one; tick "Auto confirm user"
--
-- Step 2 (SQL editor): give that account admin-dashboard rights.
--   Replace the email below with the one you created in step 1.
insert into lecturers (user_id)
select id from auth.users where lower(email) = lower('attendly.dev@gmail.com')
on conflict (user_id) do nothing;

-- Optional step 3: remove the old developer login's admin rights.
-- Uncomment and put the old email in.
-- delete from lecturers where user_id in
--   (select id from auth.users where lower(email) = lower('old-dev@example.com'));

-- Check: lists every email that can open the admin dashboard.
select u.email, l.created_at
from lecturers l join auth.users u on u.id = l.user_id
order by l.created_at;
