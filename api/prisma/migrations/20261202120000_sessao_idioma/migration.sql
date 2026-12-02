-- Idioma do catálogo do link (link de demonstração em espanhol). Nulo = português.
ALTER TABLE "sessoes" ADD COLUMN IF NOT EXISTS "idioma" TEXT;
