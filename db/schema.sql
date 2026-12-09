create extension if not exists btree_gist;
-- GO
create table if not exists reservations (
  id uuid primary key default gen_random_uuid(),
  start_at timestamptz not null,
  end_at timestamptz not null,
  status text not null default 'confirmada'
    check (status in ('pendente','confirmada','em_andamento','finalizada','cancelada','bloqueada','irregular')),
  source text not null default 'vizinho' check (source in ('vizinho','admin')),
  total_cents int not null default 0 check (total_cents >= 0),
  name text check (char_length(name) <= 80),
  apartment text check (char_length(apartment) <= 20),
  car_brand text check (char_length(car_brand) <= 40),
  car_model text check (char_length(car_model) <= 40),
  car_color text check (char_length(car_color) <= 30),
  plate text check (char_length(plate) <= 8),
  notes text check (char_length(notes) <= 1000),
  access_hash text unique,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at > start_at),
  -- Proteção real contra corrida: o próprio banco recusa intervalos sobrepostos.
  -- Ocupam a vaga: pendente, confirmada, em_andamento, irregular e bloqueada. Intervalo [) permite encaixe (21:00 sai, 21:00 entra).
  constraint no_overlap exclude using gist (tstzrange(start_at, end_at, '[)') with &&)
    where (deleted_at is null and status in ('pendente','confirmada','em_andamento','bloqueada','irregular'))
);
-- GO
-- Detalhamento de como o valor foi calculado (períodos dia/noite, tolerância de check-out). Nulo em reservas antigas.
alter table reservations add column if not exists price_breakdown jsonb;
-- GO
create index if not exists reservations_by_start on reservations (start_at) where deleted_at is null;
-- GO
create table if not exists reservation_events (
  id bigserial primary key,
  reservation_id uuid references reservations(id),  -- nulo = evento de configuração
  actor text not null check (actor in ('vizinho','admin','sistema')),
  action text not null,
  details jsonb,
  created_at timestamptz not null default now()
);
-- GO
create index if not exists events_by_reservation on reservation_events (reservation_id, created_at);
-- GO
create or replace function forbid_change() returns trigger language plpgsql as $$
begin raise exception '% em % não é permitido (histórico é imutável)', tg_op, tg_table_name; end $$;
-- GO
drop trigger if exists events_immutable on reservation_events;
-- GO
create trigger events_immutable before update or delete on reservation_events for each row execute function forbid_change();
-- GO
drop trigger if exists reservations_no_hard_delete on reservations;
-- GO
create trigger reservations_no_hard_delete before delete on reservations for each row execute function forbid_change();
-- GO
create table if not exists reservation_photos (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references reservations(id),
  mime text not null default 'image/jpeg',
  data bytea not null check (octet_length(data) <= 2000000),
  created_at timestamptz not null default now()
);
-- GO
create index if not exists photos_by_reservation on reservation_photos (reservation_id);
-- GO
-- Pagamento é separado do status da reserva: toda reserva entra como pagamento pendente; o admin marca como pago.
alter table reservations add column if not exists payment_status text not null default 'pendente' check (payment_status in ('pendente','pago'));
-- GO
alter table reservations add column if not exists paid_at timestamptz;
-- GO
create table if not exists payment_receipts (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references reservations(id),
  mime text not null check (mime in ('image/jpeg','image/png','application/pdf')),
  data bytea not null check (octet_length(data) <= 2000000),
  created_at timestamptz not null default now()
);
-- GO
create index if not exists receipts_by_reservation on payment_receipts (reservation_id);
-- GO
-- Telefone/WhatsApp do vizinho (opcional, só dígitos). Só o admin vê; usado no botão "Cobrar".
alter table reservations add column if not exists phone text check (char_length(phone) <= 20);
-- GO
-- Taxa extra (ex.: estacionou sem agendar). Já está INCLUÍDA em total_cents; aqui só para mostrar separado.
alter table reservations add column if not exists fee_cents int not null default 0 check (fee_cents >= 0);
-- GO
create table if not exists settings (key text primary key, value jsonb not null);
-- GO
insert into settings (key, value) values
  ('pricing', '{"dayPrice":30,"nightPrice":15,"dayStartHour":6,"nightStartHour":18,"checkoutTime":"10:30"}'),
  ('garage_name', '"Garagem"'),
  ('booking', '{"maximumReservationAdvanceDays":14}'),
  ('admin_epoch', '0')
on conflict do nothing;
-- GO
create table if not exists rate_limits (
  key text not null, window_start timestamptz not null, hits int not null default 1,
  primary key (key, window_start)
);
-- GO
-- Crédito do vizinho (pagou a mais / adiantou). Explicação completa em db/migrations/2026-10-22-credito.sql.
create table if not exists credits (
  id uuid primary key default gen_random_uuid(),
  amount_cents int not null check (amount_cents > 0),
  kind text not null check (kind in ('pagamento', 'manual')), -- pagamento registrado numa reserva | lançado avulso pelo admin
  reservation_id uuid references reservations(id),           -- reserva onde o dinheiro foi registrado (se houver)
  name text check (char_length(name) <= 80),                 -- de quem é o crédito (mesma regra de pessoa:
  apartment text check (char_length(apartment) <= 20),       --  nome, placa OU apartamento)
  plate text check (char_length(plate) <= 8),
  note text check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
-- GO
create table if not exists credit_uses (
  id bigserial primary key,
  credit_id uuid not null references credits(id),
  reservation_id uuid references reservations(id),           -- nulo = baixa feita pelo admin (ex.: devolveu o dinheiro)
  amount_cents int not null check (amount_cents <> 0),       -- + abateu da reserva | − voltou para o crédito
  reason text not null check (reason in ('abatimento', 'devolucao', 'baixa')),
  created_at timestamptz not null default now()
);
-- GO
create index if not exists credit_uses_by_credit on credit_uses (credit_id);
-- GO
create index if not exists credit_uses_by_reservation on credit_uses (reservation_id);
-- GO
-- Trava de segurança no próprio banco: um lote nunca fica negativo nem passa do valor recebido,
-- e uma reserva nunca recebe mais crédito do que o valor dela.
create or replace function credit_uses_check() returns trigger language plpgsql as $$
declare lote int; usado int; reserva int; abatido int;
begin
  select amount_cents into lote from credits where id = new.credit_id;
  select coalesce(sum(amount_cents), 0) into usado from credit_uses where credit_id = new.credit_id;
  if usado > lote or usado < 0 then raise exception 'crédito % ficaria com saldo inválido (%/%)', new.credit_id, usado, lote; end if;
  if new.reservation_id is not null then
    select total_cents into reserva from reservations where id = new.reservation_id;
    select coalesce(sum(amount_cents), 0) into abatido from credit_uses where reservation_id = new.reservation_id;
    if abatido > reserva or abatido < 0 then raise exception 'reserva % ficaria com crédito inválido (%/%)', new.reservation_id, abatido, reserva; end if;
  end if;
  return null;
end $$;
-- GO
drop trigger if exists credit_uses_valid on credit_uses;
-- GO
create trigger credit_uses_valid after insert on credit_uses for each row execute function credit_uses_check();
-- GO
-- Histórico imutável, igual ao de reservation_events (forbid_change já existe no schema).
drop trigger if exists credits_immutable on credits;
-- GO
create trigger credits_immutable before update or delete on credits for each row execute function forbid_change();
-- GO
drop trigger if exists credit_uses_immutable on credit_uses;
-- GO
create trigger credit_uses_immutable before update or delete on credit_uses for each row execute function forbid_change();
-- GO
-- Pedidos de crédito do vizinho. Explicação em db/migrations/2026-10-22-pedidos-de-credito.sql.
-- Pedido: o vizinho diz "mandei R$ X". Só vira crédito (lote em `credits`) quando o admin confirma.
create table if not exists credit_requests (
  id uuid primary key default gen_random_uuid(),
  amount_cents int not null check (amount_cents > 0),         -- valor informado (o admin confirma o valor que recebeu)
  status text not null default 'pendente' check (status in ('pendente', 'confirmado', 'recusado', 'cancelado')),
  source text not null default 'vizinho' check (source in ('vizinho', 'admin')),
  name text not null check (char_length(name) <= 80),
  apartment text check (char_length(apartment) <= 20),
  plate text check (char_length(plate) <= 8),
  phone text check (char_length(phone) <= 20),
  note text check (char_length(note) <= 300),                 -- recado do vizinho
  admin_note text check (char_length(admin_note) <= 300),     -- motivo da recusa / observação do admin
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- GO
create index if not exists credit_requests_pending on credit_requests (created_at) where status = 'pendente';
-- GO
-- Comprovantes do pedido: o vizinho e o admin podem anexar. Privados (só o admin vê).
create table if not exists credit_receipts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references credit_requests(id),
  actor text not null check (actor in ('vizinho', 'admin')),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'application/pdf')),
  data bytea not null check (octet_length(data) <= 2000000),
  created_at timestamptz not null default now()
);
-- GO
create index if not exists credit_receipts_by_request on credit_receipts (request_id);
-- GO
-- O lote criado na confirmação aponta para o pedido. Novo tipo de lote: 'deposito' (crédito adicionado pelo vizinho).
alter table credits add column if not exists request_id uuid references credit_requests(id);
-- GO
alter table credits drop constraint if exists credits_kind_check;
-- GO
alter table credits add constraint credits_kind_check check (kind in ('pagamento', 'manual', 'deposito'));
-- GO
-- Um pedido vira no máximo um lote (confirmar duas vezes não duplica o crédito).
create unique index if not exists credits_one_per_request on credits (request_id) where request_id is not null;
-- GO
-- Motivo do bloqueio que APARECE para os vizinhos (ex.: "Manutenção do portão"). `notes` continua só do admin.
alter table reservations add column if not exists public_reason text check (char_length(public_reason) <= 200);
-- GO
-- Pacotes de usos. Explicação completa em db/migrations/2026-12-09-pacotes.sql.
create table if not exists use_packages (
  id uuid primary key default gen_random_uuid(),
  plan_id text not null check (char_length(plan_id) <= 40),               -- plano de origem
  plan_name text not null check (char_length(plan_name) <= 60),           -- FOTO do plano no dia da venda
  plan_kind text not null check (plan_kind in ('pernoite', 'diaria')),
  uses_total int not null check (uses_total between 1 and 1000),
  list_price_cents int not null check (list_price_cents >= 0),            -- preço de tabela na venda (para ver o desconto)
  price_cents int not null check (price_cents > 0),                       -- preço COBRADO (imutável)
  valid_until date not null,                                              -- último dia (Brasília) que aceita check-in
  payment_status text not null default 'pendente' check (payment_status in ('pendente', 'pago')),
  paid_at timestamptz,
  status text not null default 'ativo' check (status in ('ativo', 'cancelado')),
  access_hash text unique,                                                -- hash do código de acesso (o código aparece uma vez)
  name text not null check (char_length(name) <= 80),                     -- dono (mesmas regras de lib/identity.ts)
  apartment text check (char_length(apartment) <= 20),
  plate text check (char_length(plate) <= 8),
  phone text check (char_length(phone) <= 20),
  car_brand text check (char_length(car_brand) <= 40),                    -- veículo padrão dos check-ins
  car_model text check (char_length(car_model) <= 40),
  car_color text check (char_length(car_color) <= 30),
  notes text check (char_length(notes) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- GO
create table if not exists use_package_uses (
  id bigserial primary key,
  package_id uuid not null references use_packages(id),
  reservation_id uuid references reservations(id),                        -- check-in ligado (nulo = ajuste do admin)
  kind text not null check (kind in ('uso', 'devolucao', 'ajuste')),
  amount int not null check (amount <> 0),                                -- −1 uso | +1 devolução | ±N ajuste
  note text check (char_length(note) <= 300),                             -- motivo (obrigatório no ajuste)
  created_at timestamptz not null default now(),
  check ((kind = 'uso' and amount = -1 and reservation_id is not null)
      or (kind = 'devolucao' and amount = 1 and reservation_id is not null)
      or (kind = 'ajuste' and reservation_id is null and note is not null))
);
-- GO
create index if not exists package_uses_by_package on use_package_uses (package_id);
create index if not exists package_uses_by_reservation on use_package_uses (reservation_id);
-- GO
-- Trava no próprio banco: o saldo nunca fica negativo nem acima do total, e um check-in gasta no máximo 1 uso
-- (não dá para devolver duas vezes). Mesmo estilo de credit_uses_check.
create or replace function use_package_uses_check() returns trigger language plpgsql as $$
declare total int; ajustes int; movs int; liquido int;
begin
  select uses_total into total from use_packages where id = new.package_id;
  select coalesce(sum(amount) filter (where kind = 'ajuste'), 0), coalesce(sum(amount) filter (where kind <> 'ajuste'), 0)
    into ajustes, movs from use_package_uses where package_id = new.package_id;
  if total + ajustes < 0 or total + ajustes + movs < 0 or movs > 0 then
    raise exception 'pacote % ficaria com saldo de usos inválido (total %, usados %)', new.package_id, total + ajustes, -movs;
  end if;
  if new.reservation_id is not null then
    select coalesce(sum(amount), 0) into liquido from use_package_uses where reservation_id = new.reservation_id;
    if liquido not in (-1, 0) then raise exception 'check-in % ficaria com uso inválido (%)', new.reservation_id, liquido; end if;
  end if;
  return null;
end $$;
-- GO
drop trigger if exists use_package_uses_valid on use_package_uses;
create trigger use_package_uses_valid after insert on use_package_uses for each row execute function use_package_uses_check();
-- GO
-- Histórico imutável (forbid_change já existe no schema).
drop trigger if exists use_package_uses_immutable on use_package_uses;
create trigger use_package_uses_immutable before update or delete on use_package_uses for each row execute function forbid_change();
-- GO
drop trigger if exists use_packages_no_delete on use_packages;
create trigger use_packages_no_delete before delete on use_packages for each row execute function forbid_change();
-- GO
-- Preço cobrado e foto do plano não mudam depois da venda; pacote cancelado não volta.
create or replace function use_packages_guard() returns trigger language plpgsql as $$
begin
  if new.price_cents is distinct from old.price_cents or new.list_price_cents is distinct from old.list_price_cents
     or new.plan_id is distinct from old.plan_id or new.plan_name is distinct from old.plan_name
     or new.plan_kind is distinct from old.plan_kind or new.uses_total is distinct from old.uses_total
     or new.created_at is distinct from old.created_at then
    raise exception 'pacote %: preço e plano gravados na venda não podem mudar', old.id;
  end if;
  if old.status = 'cancelado' and new.status <> 'cancelado' then raise exception 'pacote % cancelado não volta a ficar ativo', old.id; end if;
  return new;
end $$;
-- GO
drop trigger if exists use_packages_guarded on use_packages;
create trigger use_packages_guarded before update on use_packages for each row execute function use_packages_guard();
-- GO
-- Comprovantes do pacote: o vizinho e o admin podem anexar. Privados (só o admin vê).
create table if not exists use_package_receipts (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references use_packages(id),
  actor text not null check (actor in ('vizinho', 'admin')),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'application/pdf')),
  data bytea not null check (octet_length(data) <= 2000000),
  created_at timestamptz not null default now()
);
-- GO
create index if not exists package_receipts_by_package on use_package_receipts (package_id);
-- GO
-- Check-in = reserva de R$ 0 ligada ao pacote. package_day = dia (Brasília) do uso: no máximo 1 por dia por pacote.
alter table reservations add column if not exists package_id uuid references use_packages(id);
-- GO
alter table reservations add column if not exists package_day date;
-- GO
alter table reservations drop constraint if exists reservations_package_day_check;
-- GO
alter table reservations add constraint reservations_package_day_check check ((package_id is null) = (package_day is null));
-- GO
create unique index if not exists reservations_one_use_per_day on reservations (package_id, package_day)
  where package_id is not null and deleted_at is null and status <> 'cancelada';
-- GO
-- Eventos do pacote (venda, pagamento, uso, devolução, validade, ajuste) ficam no mesmo histórico imutável.
alter table reservation_events add column if not exists package_id uuid references use_packages(id);
-- GO
create index if not exists events_by_package on reservation_events (package_id, created_at) where package_id is not null;
