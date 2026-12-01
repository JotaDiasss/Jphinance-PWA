begin;

create schema jphinance_private;
revoke all on schema jphinance_private from public, anon, authenticated;

create table jphinance_private.vaults (
    user_id uuid primary key references auth.users(id) on delete cascade,
    key_salt bytea not null check (octet_length(key_salt) = 16),
    key_nonce bytea not null check (octet_length(key_nonce) = 12),
    wrapped_key bytea not null check (octet_length(wrapped_key) = 48),
    last_cursor bigint not null default 0 check (last_cursor between 0 and 9007199254740991)
);

create table jphinance_private.changes (
    user_id uuid not null references jphinance_private.vaults(user_id) on delete cascade,
    cursor bigint not null check (cursor between 1 and 9007199254740991),
    operation_id uuid not null,
    record_id uuid not null,
    base_version bigint not null check (base_version >= 0 and base_version < cursor),
    expected_cursor bigint check (expected_cursor >= 0 and expected_cursor < cursor),
    nonce bytea,
    ciphertext bytea,
    deleted boolean not null,
    primary key (user_id, cursor),
    unique (user_id, operation_id),
    unique (user_id, nonce),
    check (
        (deleted and nonce is null and ciphertext is null)
        or (not deleted and nonce is not null and octet_length(nonce) = 12
            and ciphertext is not null and octet_length(ciphertext) between 17 and 65536)
    )
);

create index changes_record_head on jphinance_private.changes (user_id, record_id, cursor desc);

-- Only the private functions access these tables. App roles have no table grants or RLS policies.
alter table jphinance_private.vaults enable row level security;
alter table jphinance_private.changes enable row level security;
revoke all on all tables in schema jphinance_private from public, anon, authenticated;

create function jphinance_private.require_user()
returns uuid
language plpgsql stable
set search_path = ''
as $$
declare
    caller uuid := auth.uid();
begin
    if caller is null then
        raise exception 'An authenticated account is required' using errcode = '42501';
    end if;
    return caller;
end;
$$;

create function jphinance_private.change_json(entry jphinance_private.changes)
returns jsonb
language sql immutable strict
set search_path = ''
as $$
    select jsonb_build_object(
        'version', entry.cursor,
        'operation_id', entry.operation_id,
        'record_id', entry.record_id,
        'deleted', entry.deleted,
        'nonce', encode(entry.nonce, 'base64'),
        'ciphertext', replace(encode(entry.ciphertext, 'base64'), E'\n', '')
    );
$$;

create function jphinance_private.vault(p_salt text, p_nonce text, p_wrapped_key text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
    caller uuid := jphinance_private.require_user();
    saved jphinance_private.vaults;
    created boolean := false;
begin
    if num_nonnulls(p_salt, p_nonce, p_wrapped_key) <> 0 then
        if num_nonnulls(p_salt, p_nonce, p_wrapped_key) <> 3
           or octet_length(p_salt) <> 24 or octet_length(p_nonce) <> 16 or octet_length(p_wrapped_key) <> 64 then
            raise exception 'Invalid vault envelope' using errcode = '22023';
        end if;
        insert into jphinance_private.vaults (user_id, key_salt, key_nonce, wrapped_key)
        values (caller, decode(p_salt, 'base64'), decode(p_nonce, 'base64'), decode(p_wrapped_key, 'base64'))
        on conflict (user_id) do nothing;
        created := found;
    end if;

    select * into saved from jphinance_private.vaults where user_id = caller;
    if not found then
        return jsonb_build_object('status', 'setup_required');
    end if;
    return jsonb_build_object(
        'status', 'ready',
        'created', created,
        'crypto_version', 1,
        'salt', encode(saved.key_salt, 'base64'),
        'nonce', encode(saved.key_nonce, 'base64'),
        'wrapped_key', encode(saved.wrapped_key, 'base64')
    );
end;
$$;

create function jphinance_private.push(
    p_operation_id uuid, p_record_id uuid, p_base_version bigint,
    p_deleted boolean, p_nonce text, p_ciphertext text, p_expected_cursor bigint
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
    caller uuid := jphinance_private.require_user();
    account_cursor bigint;
    packet_nonce bytea;
    packet_bytes bytea;
    saved jphinance_private.changes;
begin
    if p_operation_id is null or p_record_id is null or p_base_version is null
       or p_base_version not between 0 and 9007199254740991 or p_deleted is null
       or (p_expected_cursor is not null and p_expected_cursor not between 0 and 9007199254740991) then
        raise exception 'Invalid sync operation' using errcode = '22023';
    end if;
    if p_deleted then
        if p_nonce is not null or p_ciphertext is not null then
            raise exception 'Deletion must have an empty envelope' using errcode = '22023';
        end if;
    else
        if p_nonce is null or octet_length(p_nonce) <> 16 or p_ciphertext is null
           or octet_length(p_ciphertext) not between 24 and 87384 then
            raise exception 'Invalid encrypted record envelope' using errcode = '22023';
        end if;
        packet_nonce := decode(p_nonce, 'base64');
        packet_bytes := decode(p_ciphertext, 'base64');
        if octet_length(packet_nonce) <> 12 or octet_length(packet_bytes) not between 17 and 65536 then
            raise exception 'Invalid encrypted record envelope' using errcode = '22023';
        end if;
    end if;

    -- Writers of the same account allocate cursors and commit in the same order.
    select last_cursor into account_cursor
    from jphinance_private.vaults where user_id = caller
    for update;
    if not found then
        return jsonb_build_object('status', 'setup_required');
    end if;

    select * into saved from jphinance_private.changes where user_id = caller and operation_id = p_operation_id;
    if found then
        if saved.record_id is distinct from p_record_id or saved.base_version is distinct from p_base_version
           or saved.expected_cursor is distinct from p_expected_cursor or saved.deleted is distinct from p_deleted or saved.nonce is distinct from packet_nonce
           or saved.ciphertext is distinct from packet_bytes then
            raise exception 'Operation ID already used for a different write' using errcode = '22023';
        end if;
        return jsonb_build_object('status', 'applied', 'version', saved.cursor);
    end if;

    select * into saved from jphinance_private.changes
    where user_id = caller and record_id = p_record_id
    order by cursor desc limit 1;
    if coalesce(saved.cursor, 0) <> p_base_version then
        return jsonb_build_object('status', 'conflict', 'current',
            case when saved.cursor is not null then jphinance_private.change_json(saved) end);
    end if;
    if p_expected_cursor is not null and p_expected_cursor <> account_cursor then
        return jsonb_build_object('status', 'refresh_required');
    end if;

    insert into jphinance_private.changes
        (user_id, cursor, operation_id, record_id, base_version, expected_cursor, deleted, nonce, ciphertext)
    values (caller, account_cursor + 1, p_operation_id, p_record_id, p_base_version,
        p_expected_cursor, p_deleted, packet_nonce, packet_bytes);
    update jphinance_private.vaults set last_cursor = account_cursor + 1 where user_id = caller;
    return jsonb_build_object('status', 'applied', 'version', account_cursor + 1);
end;
$$;

create function jphinance_private.pull(p_after_cursor bigint, p_limit integer)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
    caller uuid := jphinance_private.require_user();
    result jsonb;
begin
    if p_after_cursor is null or p_after_cursor not between 0 and 9007199254740991
       or p_limit is null or p_limit not between 1 and 100 then
        raise exception 'Invalid sync page' using errcode = '22023';
    end if;

    with fetched as materialized (
        select c as entry
        from jphinance_private.changes c
        where c.user_id = caller and c.cursor > p_after_cursor
        order by c.cursor limit p_limit + 1
    ),
    page as (
        select entry from fetched order by (entry).cursor limit p_limit
    )
    select jsonb_build_object(
        'changes', coalesce(jsonb_agg(jphinance_private.change_json(entry) order by (entry).cursor), '[]'::jsonb),
        'next_cursor', coalesce(max((entry).cursor), p_after_cursor),
        'has_more', (select count(*) > p_limit from fetched)
    ) into result from page;
    return result;
end;
$$;

create function public.jphinance_vault(p_salt text default null, p_nonce text default null, p_wrapped_key text default null)
returns jsonb
language sql security invoker
set search_path = ''
as $$
    select jphinance_private.vault(p_salt, p_nonce, p_wrapped_key);
$$;

create function public.jphinance_push(
    p_operation_id uuid, p_record_id uuid, p_base_version bigint,
    p_deleted boolean, p_nonce text default null, p_ciphertext text default null,
    p_expected_cursor bigint default null
)
returns jsonb
language sql security invoker
set search_path = ''
as $$
    select jphinance_private.push(
        p_operation_id, p_record_id, p_base_version, p_deleted, p_nonce, p_ciphertext, p_expected_cursor
    );
$$;

create function public.jphinance_pull(p_after_cursor bigint default 0, p_limit integer default 50)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
    select jphinance_private.pull(p_after_cursor, p_limit);
$$;

revoke execute on all functions in schema jphinance_private from public, anon, authenticated;
grant usage on schema jphinance_private to authenticated;
grant execute on function jphinance_private.vault(text, text, text),
    jphinance_private.push(uuid, uuid, bigint, boolean, text, text, bigint),
    jphinance_private.pull(bigint, integer) to authenticated;

revoke execute on function public.jphinance_vault(text, text, text),
    public.jphinance_push(uuid, uuid, bigint, boolean, text, text, bigint),
    public.jphinance_pull(bigint, integer) from public, anon, authenticated;
grant execute on function public.jphinance_vault(text, text, text),
    public.jphinance_push(uuid, uuid, bigint, boolean, text, text, bigint),
    public.jphinance_pull(bigint, integer) to authenticated;

commit;
