-- Link de campanha: endereço público e fixo com produtos escolhidos pela loja, para disparos (um carrinho por pessoa).
CREATE TABLE "links_campanha" (
    "id" UUID NOT NULL,
    "loja_id" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "produto_ids" TEXT[],
    "idioma" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "links_campanha_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "links_campanha_codigo_key" ON "links_campanha"("codigo");
CREATE INDEX "links_campanha_loja_id_criado_em_idx" ON "links_campanha"("loja_id", "criado_em");
ALTER TABLE "links_campanha" ADD CONSTRAINT "links_campanha_loja_id_fkey" FOREIGN KEY ("loja_id") REFERENCES "lojas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A sessão guarda de qual link de campanha veio (removido o link, a sessão fica, para os relatórios).
ALTER TABLE "sessoes" ADD COLUMN "link_campanha_id" UUID;
CREATE INDEX "sessoes_link_campanha_id_idx" ON "sessoes"("link_campanha_id");
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_link_campanha_id_fkey" FOREIGN KEY ("link_campanha_id") REFERENCES "links_campanha"("id") ON DELETE SET NULL ON UPDATE CASCADE;
