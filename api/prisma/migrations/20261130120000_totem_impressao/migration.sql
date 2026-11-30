-- Totem: como imprimir o comprovante (não fiscal) ao finalizar — nenhuma, pelo navegador ou direto na impressora
-- térmica (USB, serial/COM ou Bluetooth, em ESC/POS) — e a largura do papel. Se a loja quiser, cancela no ERP o
-- pedido que não passou pelo caixa depois de algumas horas (nulo = não cancela).
ALTER TABLE "totens" ADD COLUMN "impressora" TEXT NOT NULL DEFAULT 'nenhuma';
ALTER TABLE "totens" ADD COLUMN "papel_mm" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "totens" ADD COLUMN "cancelar_sem_pagamento_horas" INTEGER;
