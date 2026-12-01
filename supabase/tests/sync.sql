begin;

insert into auth.users (id) values
    ('11111111-1111-4111-8111-111111111111'),
    ('22222222-2222-4222-8222-222222222222');

set local role anon;
do $$
begin
    begin
        perform public.jphinance_pull();
        raise exception 'Anonymous pull unexpectedly succeeded';
    exception when insufficient_privilege then
        null;
    end;
end;
$$;

set local role authenticated;
do $$
begin
    begin
        perform public.jphinance_vault();
        raise exception 'Vault lookup unexpectedly accepted a missing identity';
    exception when insufficient_privilege then
        null;
    end;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111"}', true);
do $$
declare
    salt text := encode(decode(repeat('01', 16), 'hex'), 'base64');
    nonce text := encode(decode(repeat('02', 12), 'hex'), 'base64');
    nonce2 text := encode(decode(repeat('03', 12), 'hex'), 'base64');
    ciphertext text := replace(encode(decode(repeat('ab', 100), 'hex'), 'base64'), E'\n', '');
    wrapped text := encode(decode(repeat('cd', 48), 'hex'), 'base64');
    rec uuid := '33333333-3333-4333-8333-333333333333';
    independent_rec uuid := '44444444-4444-4444-8444-444444444444';
    op1 uuid := '55555555-5555-4555-8555-555555555555';
    op2 uuid := '66666666-6666-4666-8666-666666666666';
    op3 uuid := '77777777-7777-4777-8777-777777777777';
    page jsonb;
    reply jsonb;
begin
    begin
        perform 1 from jphinance_private.changes;
        raise exception 'Direct table access unexpectedly succeeded';
    exception when insufficient_privilege then
        null;
    end;

    if public.jphinance_vault() is distinct from '{"status":"setup_required"}'::jsonb
       or public.jphinance_push(op1, rec, 0, false, nonce, ciphertext) is distinct from '{"status":"setup_required"}'::jsonb then
        raise exception 'Vault must be initialized before pushing';
    end if;
    reply := public.jphinance_vault(salt, nonce, wrapped);
    if reply->>'created' is distinct from 'true'
       or reply->>'wrapped_key' is distinct from wrapped or reply->>'crypto_version' is distinct from '1' then
        raise exception 'Vault was not initialized: %', reply;
    end if;
    reply := public.jphinance_vault(salt, nonce2, wrapped);
    if reply->>'created' is distinct from 'false' or reply->>'nonce' is distinct from nonce then
        raise exception 'A second initialization overwrote the vault: %', reply;
    end if;

    reply := public.jphinance_push(op1, rec, 0, false, nonce, ciphertext);
    if reply is distinct from '{"status":"applied","version":1}'::jsonb then
        raise exception 'First push failed: %', reply;
    end if;
    if public.jphinance_push(op1, rec, 0, false, nonce, ciphertext) is distinct from reply then
        raise exception 'An exact retry must return the original version';
    end if;
    begin
        perform public.jphinance_push(op1, independent_rec, 0, false, nonce, ciphertext);
        raise exception 'An operation ID was reused for a different record';
    exception when invalid_parameter_value then
        null;
    end;
    begin
        perform public.jphinance_push(op2, independent_rec, 0, false, nonce, ciphertext);
        raise exception 'Nonce reuse was accepted';
    exception when unique_violation then
        null;
    end;

    reply := public.jphinance_push(op2, rec, 0, false, nonce2, ciphertext);
    if reply->>'status' is distinct from 'conflict' or reply#>>'{current,version}' is distinct from '1'
       or reply#>>'{current,ciphertext}' is distinct from ciphertext then
        raise exception 'Stale concurrent edit did not return the current version: %', reply;
    end if;
    reply := public.jphinance_push(op2, independent_rec, 99, false, nonce2, ciphertext);
    if reply is distinct from '{"status":"conflict","current":null}'::jsonb then
        raise exception 'Conflict on missing record must have a null current value: %', reply;
    end if;
    if public.jphinance_push(op2, independent_rec, 0, false, nonce2, ciphertext)
       is distinct from '{"status":"applied","version":2}'::jsonb then
        raise exception 'Independent records must merge without a conflict or a cursor gap';
    end if;
    if public.jphinance_push(op3, rec, 1, true, p_expected_cursor => 1)
       is distinct from '{"status":"refresh_required"}'::jsonb then
        raise exception 'A previous account snapshot must not approve a guarded write';
    end if;
    if public.jphinance_push(op3, rec, 1, true, p_expected_cursor => 2) is distinct from '{"status":"applied","version":3}'::jsonb then
        raise exception 'Deletion was not applied';
    end if;
    if public.jphinance_push(op3, rec, 1, true, p_expected_cursor => 2)
       is distinct from '{"status":"applied","version":3}'::jsonb then
        raise exception 'An exact guarded retry must return the original result';
    end if;
    reply := public.jphinance_push('88888888-8888-4888-8888-888888888888', rec, 1, true);
    if reply#>>'{current,deleted}' is distinct from 'true' then
        raise exception 'Stale edit must encounter the tombstone: %', reply;
    end if;

    page := public.jphinance_pull(0, 2);
    if page->>'has_more' is distinct from 'true' or page->>'next_cursor' is distinct from '2'
       or page#>>'{changes,0,operation_id}' is distinct from op1::text
       or page#>>'{changes,1,record_id}' is distinct from independent_rec::text then
        raise exception 'Incorrect first page: %', page;
    end if;
    page := public.jphinance_pull(2, 2);
    if page->>'has_more' is distinct from 'false' or page->>'next_cursor' is distinct from '3'
       or page#>>'{changes,0,deleted}' is distinct from 'true' then
        raise exception 'Incorrect second page: %', page;
    end if;
    if public.jphinance_pull(3, 2) is distinct from '{"changes":[],"has_more":false,"next_cursor":3}'::jsonb then
        raise exception 'Empty page did not preserve its cursor';
    end if;
end;
$$;

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222222"}', true);
do $$
declare
    salt text := encode(decode(repeat('01', 16), 'hex'), 'base64');
    nonce text := encode(decode(repeat('02', 12), 'hex'), 'base64');
    wrapped text := encode(decode(repeat('cd', 48), 'hex'), 'base64');
    ciphertext text := encode(decode(repeat('ef', 20), 'hex'), 'base64');
begin
    if public.jphinance_vault() is distinct from '{"status":"setup_required"}'::jsonb
       or public.jphinance_pull() is distinct from '{"changes":[],"has_more":false,"next_cursor":0}'::jsonb then
        raise exception 'A second account can see the first account';
    end if;
    perform public.jphinance_vault(salt, nonce, wrapped);
    if public.jphinance_push('55555555-5555-4555-8555-555555555555',
       '33333333-3333-4333-8333-333333333333', 0, false, nonce, ciphertext)
       is distinct from '{"status":"applied","version":1}'::jsonb then
        raise exception 'Operation IDs, records, nonces and cursors must be scoped to their account';
    end if;
end;
$$;

reset role;
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
do $$
begin
    if (select count(*) from jphinance_private.vaults) <> 1
       or (select count(*) from jphinance_private.changes) <> 1 then
        raise exception 'Deleting an auth account must remove only its own vault and records';
    end if;
end;
$$;

rollback;
