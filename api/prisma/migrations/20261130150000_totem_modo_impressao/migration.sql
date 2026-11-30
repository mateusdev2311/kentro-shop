-- Totem: a impressão deixa de ser liga/desliga e passa a ter o modo (nenhuma, navegador, usb, serial, bluetooth) e a
-- largura do papel. Escrita para funcionar em qualquer estado do banco: o que já existir não é recriado, e o totem que
-- imprimia pela opção antiga continua imprimindo, agora pelo modo "navegador" (que era o que a opção fazia).
ALTER TABLE "totens" ADD COLUMN IF NOT EXISTS "impressora" TEXT NOT NULL DEFAULT 'nenhuma';
ALTER TABLE "totens" ADD COLUMN IF NOT EXISTS "papel_mm" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "totens" ADD COLUMN IF NOT EXISTS "cancelar_sem_pagamento_horas" INTEGER;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'totens' AND column_name = 'imprimir_comprovante') THEN
    UPDATE "totens" SET "impressora" = 'navegador' WHERE "imprimir_comprovante" AND "impressora" = 'nenhuma';
    ALTER TABLE "totens" DROP COLUMN "imprimir_comprovante";
  END IF;
END $$;
