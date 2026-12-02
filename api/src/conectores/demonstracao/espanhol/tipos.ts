// Tradução para o espanhol de um ramo da demonstração. Só os textos: preço, estoque, cores, ids e SKUs continuam
// os do ramo em português (nichos/). O que faltar aqui sai em português.

export interface TraducaoProduto {
  nome: string;
  descricao: string;
  descricaoCurta?: string;
  /** Selo do produto (regras.selo), quando ele tem. */
  selo?: string;
  /** Nome do atributo das variações (ex.: "Tamanho" → "Talla"), quando o produto tem variações. */
  atributo?: string;
  /** Id da variação → nome em espanhol (ex.: "FRD-PCT-P": "Pequeño"). Só as que mudam. */
  variacoes?: Record<string, string>;
  /** Textos desenhados na imagem do produto (visual.rotulo e visual.detalhe), quando ela tem. */
  rotulo?: string;
  detalhe?: string;
}

export interface TraducaoNicho {
  /** Nome do ramo (ex.: "Farmacia"). */
  nome: string;
  loja: { nome: string; tituloDestaque: string; boasVindas: string; vitrineTitulo: string };
  /** Mesma ordem dos banners do ramo. */
  banners: { titulo: string; subtitulo: string }[];
  /** Id da categoria → nome. */
  categorias: Record<string, string>;
  /** SKU (= id) do produto → textos. */
  produtos: Record<string, TraducaoProduto>;
}
