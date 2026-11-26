-- Totem de autoatendimento na loja física: link fixo e público; cada compra vira uma sessão própria.
CREATE TABLE "totens" (
    "id" UUID NOT NULL,
    "loja_id" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "loja_retirada_id" TEXT NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "totens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "totens_codigo_key" ON "totens"("codigo");
CREATE INDEX "totens_loja_id_criado_em_idx" ON "totens"("loja_id", "criado_em");
ALTER TABLE "totens" ADD CONSTRAINT "totens_loja_id_fkey" FOREIGN KEY ("loja_id") REFERENCES "lojas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A compra do totem guarda de qual totem veio (removido o totem, a sessão fica, para os relatórios).
ALTER TABLE "sessoes" ADD COLUMN "totem_id" UUID;
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_totem_id_fkey" FOREIGN KEY ("totem_id") REFERENCES "totens"("id") ON DELETE SET NULL ON UPDATE CASCADE;
