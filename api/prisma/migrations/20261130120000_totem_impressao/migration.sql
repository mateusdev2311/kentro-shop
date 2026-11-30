-- Totem: imprimir o comprovante (não fiscal) ao finalizar e, se a loja quiser, cancelar no ERP o pedido que não
-- passou pelo caixa depois de algumas horas (nulo = não cancela).
ALTER TABLE "totens" ADD COLUMN "imprimir_comprovante" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "totens" ADD COLUMN "cancelar_sem_pagamento_horas" INTEGER;
