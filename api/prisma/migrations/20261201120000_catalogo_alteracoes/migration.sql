-- Atualização parcial da cópia do catálogo (ex.: estoque do DS Connect entre uma cópia completa e outra).
ALTER TABLE "catalogos_kentro" ADD COLUMN IF NOT EXISTS "alteracoes_em" TIMESTAMP(3);
ALTER TABLE "catalogos_kentro" ADD COLUMN IF NOT EXISTS "alteracoes_erro_em" TIMESTAMP(3);
