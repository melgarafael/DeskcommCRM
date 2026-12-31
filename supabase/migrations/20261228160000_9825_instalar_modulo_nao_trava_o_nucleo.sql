-- manifest: **Instalar um módulo não trava mais as tabelas do núcleo (#7251).** `fn_aplicar_travas_de_suporte()` passa a refazer as policies `support_write_*` só na tabela em que elas faltam ou estão diferentes; antes derrubava e recriava as três em toda tabela de organização, com ACCESS EXCLUSIVE até o fim da instalação, e fechava deadlock com as leituras em andamento.
--
-- Toda provisionadora termina em `fn_proteger_modulo_provisionado()`, que chama esta função. O
-- `drop policy`/`create policy` pega ACCESS EXCLUSIVE, o único modo que conflita com o SELECT, e
-- a transação da instalação segurava uma tabela enquanto pedia a próxima. A leitura de permissões
-- segura `user_organizations` e pede `organizations`: na ordem oposta, 40P01.
--
-- O estado final é o mesmo: a regra de seleção e as três policies não mudam. O que muda é não
-- tocar na tabela que já está certa. A primeira consulta a `pg_policy` não trava tabela nenhuma.
create or replace function public.fn_aplicar_travas_de_suporte()
returns void
language plpgsql
set search_path = public
as $f$
declare r record; v_col text; v_guarda text; v_existentes int; v_certas int;
begin
 for r in select c.oid,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='r' and c.relrowsecurity
 and (exists(select 1 from pg_attribute a where a.attrelid=c.oid and a.attname='organization_id' and not a.attisdropped) or c.relname='organizations')
 loop
 v_col:=case when r.relname='organizations' then 'id' else 'organization_id' end;
 -- Como `pg_get_expr` imprime a guarda com o search_path desta função. Texto diferente só faz a
 -- policy ser refeita: o erro possível é travar uma tabela a mais, nunca deixar trava errada.
 v_guarda:=format('fn_support_write_allowed(%I)',v_col);
 select count(*),
   count(*) filter (where not p.polpermissive and p.polroles=array['authenticated'::regrole::oid] and case p.polname
     when 'support_write_insert' then p.polcmd='a' and p.polqual is null and pg_get_expr(p.polwithcheck,p.polrelid)=v_guarda
     when 'support_write_update' then p.polcmd='w' and pg_get_expr(p.polqual,p.polrelid)=v_guarda and pg_get_expr(p.polwithcheck,p.polrelid)=v_guarda
     else p.polcmd='d' and p.polwithcheck is null and pg_get_expr(p.polqual,p.polrelid)=v_guarda end)
   into v_existentes,v_certas
   from pg_policy p where p.polrelid=r.oid and p.polname in ('support_write_insert','support_write_update','support_write_delete');
 if not (has_table_privilege('authenticated',r.oid,'insert') or has_table_privilege('authenticated',r.oid,'update') or has_table_privilege('authenticated',r.oid,'delete')) then
   if v_existentes=0 then continue; end if;
   execute format('drop policy if exists support_write_insert on public.%I',r.relname);
   execute format('drop policy if exists support_write_update on public.%I',r.relname);
   execute format('drop policy if exists support_write_delete on public.%I',r.relname);
   continue; -- tabela server-only mantém ZERO policies, contrato mais restritivo
 end if;
 if v_certas=3 then continue; end if;
 execute format('drop policy if exists support_write_insert on public.%I',r.relname);
 execute format('create policy support_write_insert on public.%I as restrictive for insert to authenticated with check (public.fn_support_write_allowed(%I))',r.relname,v_col);
 execute format('drop policy if exists support_write_update on public.%I',r.relname);
 execute format('create policy support_write_update on public.%I as restrictive for update to authenticated using (public.fn_support_write_allowed(%I)) with check (public.fn_support_write_allowed(%I))',r.relname,v_col,v_col);
 execute format('drop policy if exists support_write_delete on public.%I',r.relname);
 execute format('create policy support_write_delete on public.%I as restrictive for delete to authenticated using (public.fn_support_write_allowed(%I))',r.relname,v_col);
 end loop;
end $f$;
revoke execute on function public.fn_aplicar_travas_de_suporte() from public, anon, authenticated, service_role;
