-- Unidades (filiais) de uma rede: cada uma com as suas credenciais (ex.: CNPJ e chave da API da Automatiza),
-- as suas filas da Kentro e a sua cópia do catálogo (estoque e preço da filial).
CREATE TABLE "unidades_loja" (
    "id" UUID NOT NULL,
    "loja_id" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "credenciais_cifradas" BYTEA NOT NULL,
    "iv" BYTEA NOT NULL,
    "filas" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "padrao" BOOLEAN NOT NULL DEFAULT false,
    "status" "StatusIntegracao" NOT NULL DEFAULT 'pendente',
    "ultimo_teste_em" TIMESTAMP(3),
    "ultimo_erro" TEXT,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "unidades_loja_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "unidades_loja_loja_id_criado_em_idx" ON "unidades_loja"("loja_id", "criado_em");
ALTER TABLE "unidades_loja" ADD CONSTRAINT "unidades_loja_loja_id_fkey" FOREIGN KEY ("loja_id") REFERENCES "lojas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A cópia do catálogo passa a ser por unidade ("" = loja sem unidades, como até agora).
ALTER TABLE "catalogos_kentro" ADD COLUMN "unidade" TEXT NOT NULL DEFAULT '';
ALTER TABLE "catalogos_kentro" DROP CONSTRAINT "catalogos_kentro_pkey";
ALTER TABLE "catalogos_kentro" ADD CONSTRAINT "catalogos_kentro_pkey" PRIMARY KEY ("loja_id", "unidade");

ALTER TABLE "produtos_kentro" ADD COLUMN "unidade" TEXT NOT NULL DEFAULT '';
ALTER TABLE "produtos_kentro" DROP CONSTRAINT "produtos_kentro_pkey";
ALTER TABLE "produtos_kentro" ADD CONSTRAINT "produtos_kentro_pkey" PRIMARY KEY ("loja_id", "unidade", "id");
DROP INDEX "produtos_kentro_loja_id_sku_idx";
DROP INDEX "produtos_kentro_loja_id_nome_idx";
CREATE INDEX "produtos_kentro_loja_id_unidade_sku_idx" ON "produtos_kentro"("loja_id", "unidade", "sku");
CREATE INDEX "produtos_kentro_loja_id_unidade_nome_idx" ON "produtos_kentro"("loja_id", "unidade", "nome");

-- Sessão e totem: de qual unidade (nula = loja sem unidades, ou a unidade padrão).
ALTER TABLE "sessoes" ADD COLUMN "unidade_id" UUID;
ALTER TABLE "totens" ADD COLUMN "unidade_id" UUID;
