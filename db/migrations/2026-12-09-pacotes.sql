-- PACOTES DE USOS (ex.: "30 pernoites", "30 diárias"): a moradora compra N usos que não precisam ser em dias seguidos
-- e dá check-in nos dias em que usa a vaga. Cole no Neon > SQL Editor e rode (branch `teste` e depois `production`).
-- Só ADICIONA coisas (tabelas, colunas, índices, triggers e um valor em `settings`): não altera nem apaga dados.
-- Pode rodar mais de uma vez. (É o mesmo trecho do fim de db/schema.sql; `npm run db:init` também aplica.)
-- Precisa das migrações anteriores já aplicadas (usa a função forbid_change do schema).
--
-- Modelo (igual ao do crédito em dinheiro, só que contando USOS em vez de centavos):
--  - `use_packages`: a venda. Guarda uma FOTO do plano (nome, tipo, total de usos) e o preço COBRADO, que nunca muda.
--  - `use_package_uses`: razão (livro-caixa) de usos. Check-in = linha −1; check-in cancelado = +1; ajuste do admin = ±N.
--    Saldo = usos do plano + soma das linhas. Nada é editado nem apagado; o banco recusa saldo negativo.
--  - Cada check-in é uma RESERVA normal de R$ 0 ligada ao pacote (`reservations.package_id`): calendário, conflitos,
--    bloqueios e status continuam funcionando como sempre.

-- Planos à venda (editáveis em Configurações). Preços em centavos; minPriceCents = menor preço com desconto.
insert into settings (key, value) values ('package_plans', '[
  {"id":"pernoites-30","name":"30 pernoites","kind":"pernoite","uses":30,"priceCents":30000,"minPriceCents":27000,"validityDays":60,"active":true},
  {"id":"diarias-30","name":"30 diárias","kind":"diaria","uses":30,"priceCents":55000,"minPriceCents":50000,"validityDays":60,"active":true}
]'::jsonb) on conflict do nothing;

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

create index if not exists package_uses_by_package on use_package_uses (package_id);
create index if not exists package_uses_by_reservation on use_package_uses (reservation_id);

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

drop trigger if exists use_package_uses_valid on use_package_uses;
create trigger use_package_uses_valid after insert on use_package_uses for each row execute function use_package_uses_check();

-- Histórico imutável (forbid_change já existe no schema).
drop trigger if exists use_package_uses_immutable on use_package_uses;
create trigger use_package_uses_immutable before update or delete on use_package_uses for each row execute function forbid_change();

drop trigger if exists use_packages_no_delete on use_packages;
create trigger use_packages_no_delete before delete on use_packages for each row execute function forbid_change();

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

drop trigger if exists use_packages_guarded on use_packages;
create trigger use_packages_guarded before update on use_packages for each row execute function use_packages_guard();

-- Comprovantes do pacote: o vizinho e o admin podem anexar. Privados (só o admin vê).
create table if not exists use_package_receipts (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references use_packages(id),
  actor text not null check (actor in ('vizinho', 'admin')),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'application/pdf')),
  data bytea not null check (octet_length(data) <= 2000000),
  created_at timestamptz not null default now()
);

create index if not exists package_receipts_by_package on use_package_receipts (package_id);

-- Check-in = reserva de R$ 0 ligada ao pacote. package_day = dia (Brasília) do uso: no máximo 1 por dia por pacote.
alter table reservations add column if not exists package_id uuid references use_packages(id);

alter table reservations add column if not exists package_day date;

alter table reservations drop constraint if exists reservations_package_day_check;

alter table reservations add constraint reservations_package_day_check check ((package_id is null) = (package_day is null));

create unique index if not exists reservations_one_use_per_day on reservations (package_id, package_day)
  where package_id is not null and deleted_at is null and status <> 'cancelada';

-- Eventos do pacote (venda, pagamento, uso, devolução, validade, ajuste) ficam no mesmo histórico imutável.
alter table reservation_events add column if not exists package_id uuid references use_packages(id);

create index if not exists events_by_package on reservation_events (package_id, created_at) where package_id is not null;
