begin;

create or replace function jphinance_private.require_user()
returns uuid
language plpgsql stable
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
begin
    if caller is null or auth.jwt()->>'aal' is distinct from 'aal2' then
        raise exception 'Authenticator verification is required' using errcode = '42501';
    end if;
    return caller;
end;
$$;

-- The authenticated account owns a server-held record key. Existing encrypted
-- changes must be migrated with their original key before this can be enabled.
alter table jphinance_private.vaults
    add column master_key bytea check (master_key is null or octet_length(master_key) = 32);
alter table jphinance_private.vaults
    alter column key_salt drop not null,
    alter column key_nonce drop not null,
    alter column wrapped_key drop not null;

create function jphinance_private.account_key(p_master text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
    caller uuid := jphinance_private.require_user();
    proposed bytea;
    saved bytea;
begin
    proposed := decode(p_master, 'base64');
    if octet_length(proposed) <> 32 then
        raise exception 'Invalid account key' using errcode = '22023';
    end if;
    insert into jphinance_private.vaults (user_id, master_key)
    values (caller, proposed)
    on conflict (user_id) do nothing;

    select master_key into saved from jphinance_private.vaults
    where user_id = caller for update;
    if saved is null then
        if exists (select 1 from jphinance_private.changes where user_id = caller) then
            raise exception 'Existing encrypted records require migration' using errcode = '22023';
        end if;
        update jphinance_private.vaults set master_key = proposed where user_id = caller;
        saved := proposed;
    end if;
    return jsonb_build_object('key', encode(saved, 'base64'));
end;
$$;

create function public.jphinance_account_key(p_master text)
returns jsonb language sql security invoker
set search_path = ''
as $$ select jphinance_private.account_key(p_master); $$;

revoke execute on function jphinance_private.account_key(text),
    public.jphinance_account_key(text) from public, anon, authenticated;
grant execute on function jphinance_private.account_key(text),
    public.jphinance_account_key(text) to authenticated;

commit;
