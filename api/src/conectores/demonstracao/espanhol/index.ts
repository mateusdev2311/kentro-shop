import { farmaciaEs } from './farmacia';
import { mercadoEs } from './mercado';
import { petshopEs } from './petshop';
import { revestimentosEs } from './revestimentos';
import { TraducaoNicho } from './tipos';

export type { TraducaoNicho, TraducaoProduto } from './tipos';

/** Tradução para o espanhol de cada ramo da demonstração, pelo id do nicho. */
export const TRADUCOES_ES: Record<string, TraducaoNicho> = {
  revestimentos: revestimentosEs,
  farmacia: farmaciaEs,
  petshop: petshopEs,
  mercado: mercadoEs,
};
