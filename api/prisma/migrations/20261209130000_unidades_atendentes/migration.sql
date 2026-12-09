-- Atendentes (usuários da Kentro) de cada unidade (filial): o atendente do atendimento escolhe a filial.
ALTER TABLE "unidades_loja" ADD COLUMN "atendentes" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
