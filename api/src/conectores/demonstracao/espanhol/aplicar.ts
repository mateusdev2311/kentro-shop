import { Categoria, Produto } from '../../../contratos/modelo';
import { TRADUCOES_ES } from './index';
import { TraducaoNicho, TraducaoProduto } from './tipos';

// O link da demonstração em espanhol: os produtos, as categorias e a aparência do ramo saem com os textos de
// espanhol/, por cima dos dados em português. Preço, estoque, ids e SKUs não mudam (o carrinho e o painel
// continuam os mesmos). Produto que não é da demonstração passa como está.

export const IDIOMAS = ['pt', 'es'] as const;
export type Idioma = (typeof IDIOMAS)[number];

/** Idioma gravado na sessão: só "es" muda alguma coisa; o resto (inclusive nulo) é português. */
export const idiomaDe = (valor: string | null | undefined): Idioma => (valor === 'es' ? 'es' : 'pt');

const PRODUTOS = new Map<string, TraducaoProduto>();
const CATEGORIAS = new Map<string, string>();
for (const nicho of Object.values(TRADUCOES_ES)) {
  for (const [sku, t] of Object.entries(nicho.produtos)) PRODUTOS.set(sku, t);
  for (const [id, nome] of Object.entries(nicho.categorias)) CATEGORIAS.set(id, nome);
}

export const traducaoDoNicho = (id: string): TraducaoNicho | undefined => TRADUCOES_ES[id];
export const traducaoDoProduto = (sku: string): TraducaoProduto | undefined => PRODUTOS.get(sku);

/** Os textos em espanhol de um produto, para a busca achar "alimento" no link em espanhol. */
export function textoDeBuscaEs(sku: string): string {
  const t = PRODUTOS.get(sku);
  return t ? [t.nome, t.descricaoCurta ?? '', ...Object.values(t.variacoes ?? {})].join(' ') : '';
}

const PASTA_IMAGENS = '/demo/imagens/';
/** As imagens da demonstração têm texto desenhado (ex.: "Cães Adultos"): em espanhol, a versão da pasta es/. */
export const imagemEs = (url: string): string =>
  url.includes(PASTA_IMAGENS) && !url.includes(`${PASTA_IMAGENS}es/`) ? url.replace(PASTA_IMAGENS, `${PASTA_IMAGENS}es/`) : url;

export function produtoNoIdioma(p: Produto, idioma: Idioma, seloOriginal?: string): Produto {
  if (idioma !== 'es') return p;
  const t = PRODUTOS.get(p.id);
  if (!t) return p;
  const atributoPt = p.atributosVariacao?.[0];
  const atributo = (chave: string) => (t.atributo && chave === atributoPt ? t.atributo : chave);
  const regras = p.regras && {
    ...p.regras,
    // Selo gravado pela loja (diferente do da demonstração) continua o dela.
    ...(p.regras.selo && t.selo && (!seloOriginal || p.regras.selo === seloOriginal) ? { selo: t.selo } : {}),
  };
  return {
    ...p,
    nome: t.nome,
    descricao: t.descricao,
    ...(t.descricaoCurta ? { descricaoCurta: t.descricaoCurta } : {}),
    imagens: p.imagens.map(imagemEs),
    ...(p.atributosVariacao ? { atributosVariacao: p.atributosVariacao.map(atributo) } : {}),
    variacoes: p.variacoes.map((v) => {
      const nome = t.variacoes?.[v.id] ?? v.nome;
      const atributos = Object.fromEntries(Object.entries(v.atributos).map(([k, valor]) => (k === atributoPt ? [atributo(k), nome] : [k, valor])));
      return { ...v, nome, atributos, ...(v.imagem ? { imagem: imagemEs(v.imagem) } : {}) };
    }),
    ...(regras ? { regras } : {}),
  };
}

export function categoriaNoIdioma(c: Categoria, idioma: Idioma): Categoria {
  const nome = idioma === 'es' ? CATEGORIAS.get(c.id) : undefined;
  return nome ? { ...c, nome } : c;
}

/** Item do carrinho: o nome foi gravado em português quando o cliente adicionou. */
export function itemNoIdioma<T extends { produtoId: string; variacaoId: string | null; nome: string; variacaoNome: string | null; imagem: string | null }>(
  item: T,
  idioma: Idioma,
): T {
  const t = idioma === 'es' ? PRODUTOS.get(item.produtoId) : undefined;
  if (!t) return item;
  return {
    ...item,
    nome: t.nome,
    variacaoNome: (item.variacaoId && t.variacoes?.[item.variacaoId]) || item.variacaoNome,
    imagem: item.imagem && imagemEs(item.imagem),
  };
}
