-- Start from zero access, then grant the minimum.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Public, read-only published content
grant select on public.notices, public.events, public.gallery_items, public.videos, public.site_settings to anon, authenticated;
-- Staff (active + 2FA/aal2) may write content
grant insert, update, delete on public.notices, public.events, public.gallery_items, public.videos to authenticated;
grant update on public.site_settings to authenticated;  -- row is seeded; never inserted/deleted by clients

do $$
declare t text;
begin
  foreach t in array array['notices','events','gallery_items','videos'] loop
    execute format('create policy "public read" on public.%I for select to anon, authenticated using (true)', t);
    execute format('create policy "staff insert" on public.%I for insert to authenticated with check ((select private.is_staff()))', t);
    execute format('create policy "staff update" on public.%I for update to authenticated using ((select private.is_staff())) with check ((select private.is_staff()))', t);
    execute format('create policy "staff delete" on public.%I for delete to authenticated using ((select private.is_staff()))', t);
  end loop;
end $$;

create policy "public read" on public.site_settings for select to anon, authenticated using (true);
create policy "staff update" on public.site_settings for update to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Profiles: read-only from the client, column-restricted (temp_password_hash is never exposed)
grant select (id, email, full_name, role, active, must_change_password, created_at) on public.profiles to authenticated;
create policy "own or admin read" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));
-- No insert/update/delete policies: only the service role (admin-users function) or SQL can change profiles.

-- Audit log: admin read only
grant select on public.audit_log to authenticated;
create policy "admin read" on public.audit_log for select to authenticated
  using ((select private.is_admin()));

-- Password-change acknowledgement: the ONLY RPC. authenticated + aal2 + hash really changed.
create or replace function public.complete_password_change() returns void
language plpgsql security definer set search_path = '' as $$
declare cur text; tmp text;
begin
  if not private.is_aal2() then
    raise exception 'two-step verification required' using errcode = '42501';
  end if;
  select u.encrypted_password, p.temp_password_hash into cur, tmp
    from public.profiles p join auth.users u on u.id = p.id
    where p.id = (select auth.uid()) and p.active;
  if not found then raise exception 'not permitted' using errcode = '42501'; end if;
  if tmp is not null and cur = tmp then
    raise exception 'password has not been changed' using errcode = '22023';
  end if;
  update public.profiles set must_change_password = false where id = (select auth.uid());
end $$;
revoke all on function public.complete_password_change() from public, anon;
grant execute on function public.complete_password_change() to authenticated;
