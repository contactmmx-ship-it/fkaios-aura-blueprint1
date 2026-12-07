-- Founder decision 7 Dec 2026 (approved): one master register of all work, from every
-- tool and account, lives in project_hub. Additive only: four nullable columns and a
-- unique key for the nightly sheet sync. No existing row, column or policy changes.
-- Rows of the register use type = 'work_item'. Reversible: drop the four columns and index.

alter table public.project_hub
  add column if not exists tool text,          -- where it was made / lives (Claude, Vercel, Lovable, Gemini ...)
  add column if not exists is_final text,      -- 'Final' | 'Purana' | 'Pata nahi' | '—'
  add column if not exists link text,          -- URL of the work
  add column if not exists master_key text;    -- stable key from the Master sheet, for upsert

alter table public.project_hub
  drop constraint if exists project_hub_is_final_check;
alter table public.project_hub
  add constraint project_hub_is_final_check
  check (is_final is null or is_final in ('Final', 'Purana', 'Pata nahi', '—'));

create unique index if not exists project_hub_master_key_uidx
  on public.project_hub (master_key) where master_key is not null;

comment on column public.project_hub.tool is 'Master register: tool/account where the work was made or lives';
comment on column public.project_hub.is_final is 'Master register: Final / Purana / Pata nahi (founder decides Pata nahi)';
comment on column public.project_hub.link is 'Master register: link to the work';
comment on column public.project_hub.master_key is 'Master register: stable key used by the nightly sheet -> FKAIOS sync';
