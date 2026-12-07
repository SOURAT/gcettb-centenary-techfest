-- FIRST ADMIN (run once). There is intentionally NO public endpoint that can create an admin.
--
-- 1. Supabase Dashboard -> Authentication -> Users -> Add user -> Create new user.
--    Use the admin's real email, a strong password (12+ chars), and tick "Auto Confirm User".
-- 2. Replace the two placeholders below and run this in Dashboard -> SQL Editor.
-- 3. The admin signs in on the site, scans the QR code to enrol two-step verification, and is in.
insert into public.profiles (id, email, full_name, role, active, must_change_password)
select id, email, 'REPLACE WITH FULL NAME', 'admin', true, false
from auth.users
where email = 'REPLACE-WITH-ADMIN-EMAIL@example.com'
on conflict (id) do update set role = 'admin', active = true, must_change_password = false;
