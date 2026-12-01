import { createHash } from 'node:crypto';
import { Categoria, HistoricoCliente, Produto, Variacao } from '../../contratos/modelo';
import { CatalogoLocal, Conector, CtxConector, ProdutoSincronizado } from '../nucleo/conector';
import { CredencialInvalida, NaoEncontrado, RecusadoPelaPlataforma } from '../nucleo/erros';
import { numero as numeroDe, urlHttps } from '../nucleo/texto';

// DS Connect (ERP Data System, varejo de moda): API só de leitura (GET), chave no cabeçalho X-Api-Key.
// Cada chamada consome tokens da franquia da loja (10 mil por loja/mês; 1 por chamada na maioria das rotas, 5 nas
// listas pesadas, mais um extra em respostas grandes), e cada página de uma lista é uma chamada. Por isso:
//  - a cópia completa (produtos, preços, saldos e fotos novas) roda uma vez por dia;
//  - entre uma e outra, a cada 15 min, só os saldos que movimentaram (1 token) atualizam a cópia;
//  - o pedido segue para o atendente (a API não grava nada no ERP).
// O formato das respostas não está no catálogo da Data System: a leitura aceita os nomes de campo mais prováveis
// (sem diferenciar maiúsculas, _ ou -). Conferir com o openapi.json do Portal do Cliente antes de ir para produção.

type Bruto = Record<string, unknown>;

/** Itens por página pedidos à API (cada página = 1 chamada = tokens). */
export const ITENS_POR_PAGINA = 500;
/** Proteção: acima disso a leitura para com erro, em vez de gastar a franquia inteira. */
export const MAX_PAGINAS = 200;
/** Na atualização parcial, quantos SKUs novos (com estoque e fora da cópia) são lidos um a um, por rodada. */
export const MAX_NOVOS_POR_RODADA = 10;
const DATA_INICIAL_FOTOS = '2000-01-01';
/** O ERP grava a hora de Brasília. */
const FUSO_ERP = '-03:00';

// ── Leitura tolerante dos campos ──────────────────────────────────────────────────────────────────────────

const normalizar = (nome: string): string => nome.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Primeiro campo presente (não vazio) entre os nomes, sem diferenciar maiúsculas, _ ou -. */
export function campo(o: unknown, ...nomes: string[]): unknown {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
  const porNome = new Map<string, unknown>();
  for (const [k, v] of Object.entries(o as Bruto)) porNome.set(normalizar(k), v);
  for (const nome of nomes) {
    const v = porNome.get(normalizar(nome));
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

/** Texto de um valor que pode vir como objeto ({ codigo, descricao }). */
export function textoDe(v: unknown, preferir: 'descricao' | 'codigo' = 'descricao'): string {
  if (v == null) return '';
  if (typeof v === 'object' && !Array.isArray(v)) {
    const ordem = preferir === 'descricao' ? ['descricao', 'nome', 'descricaoCompleta', 'codigo', 'id'] : ['codigo', 'id', 'descricao', 'nome'];
    return textoDe(campo(v, ...ordem), preferir);
  }
  return String(v).replace(/\s+/g, ' ').trim();
}

const numero = (v: unknown): number => numeroDe(typeof v === 'object' ? textoDe(v, 'codigo') : (v as string | number)) ?? 0;
const centavos = (n: number): number => Math.round(n * 100) / 100;

/** Os registros de uma resposta: a própria lista, ou a primeira lista dentro do envelope. */
export function listaDe(corpo: unknown): Bruto[] {
  if (Array.isArray(corpo)) return corpo.filter((i): i is Bruto => !!i && typeof i === 'object');
  if (!corpo || typeof corpo !== 'object') return [];
  const envelope = campo(corpo, 'dados', 'data', 'itens', 'items', 'content', 'registros', 'resultado', 'result', 'results', 'lista', 'records');
  if (Array.isArray(envelope)) return listaDe(envelope);
  if (envelope && typeof envelope === 'object') return listaDe(envelope);
  const primeira = Object.values(corpo as Bruto).find(Array.isArray);
  if (primeira) return listaDe(primeira);
  return [];
}

/** Um registro (rotas de consulta direta): o primeiro da lista, ou o próprio objeto quando não vem lista. */
export function registroDe(corpo: unknown): Bruto | undefined {
  const [primeiro] = listaDe(corpo);
  if (primeiro) return primeiro;
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return undefined;
  const envelope = campo(corpo, 'dados', 'data', 'resultado', 'result');
  const o = (envelope && typeof envelope === 'object' && !Array.isArray(envelope) ? envelope : corpo) as Bruto;
  return Object.keys(o).length ? o : undefined;
}

/** Quantas páginas a resposta diz ter; null = não diz. */
export function totalDePaginas(corpo: unknown, porPagina: number): number | null {
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) return null;
  const onde = [corpo, campo(corpo, 'paginacao', 'pagination', 'meta', 'pageable', 'page')].filter(Boolean);
  for (const o of onde) {
    const paginas = numero(campo(o, 'totalPaginas', 'totalPages', 'quantidadePaginas', 'qtdPaginas', 'paginas', 'pages', 'lastPage', 'ultimaPagina'));
    if (paginas > 0) return Math.floor(paginas);
    const total = campo(o, 'totalItens', 'totalRegistros', 'totalElements', 'quantidadeRegistros', 'totalItems', 'total', 'count');
    if (total !== undefined && Number.isFinite(numero(total))) return Math.ceil(numero(total) / porPagina);
  }
  return null;
}

// ── Chamadas ──────────────────────────────────────────────────────────────────────────────────────────────

/** Endereço base sem barra no fim e sem /api/v1 (as rotas já trazem a versão). */
export function baseDaApi(credenciais: Record<string, string>): string {
  return (credenciais.url_api ?? '').trim().replace(/\/+$/, '').replace(/\/api(\/v\d+)?$/i, '');
}

type Params = Record<string, string | number | boolean | undefined>;

async function chamar(ctx: CtxConector, operacao: string, caminho: string, params: Params = {}): Promise<unknown> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') query.set(k, String(v));
  const resposta = await ctx.http.requisitar({
    metodo: 'GET',
    url: `${baseDaApi(ctx.credenciais)}${caminho}${query.size ? `?${query}` : ''}`,
    operacao,
    cabecalhos: { 'X-Api-Key': (ctx.credenciais.api_key ?? '').trim() },
  });
  if (typeof resposta.corpo === 'string') {
    throw new RecusadoPelaPlataforma('O endereço não respondeu como a API do DS Connect. Confira o Endereço da API.');
  }
  return resposta.corpo;
}

/** Todas as páginas de uma lista. Para quando a resposta diz o total, ou quando vem uma página incompleta. */
export async function lerTodas(ctx: CtxConector, operacao: string, caminho: string, params: Params = {}): Promise<Bruto[]> {
  const todos: Bruto[] = [];
  for (let pagina = 1; ; pagina++) {
    if (pagina > MAX_PAGINAS) {
      throw new RecusadoPelaPlataforma(`A lista ${operacao} do DS Connect passou de ${MAX_PAGINAS} páginas: a leitura parou para não consumir a franquia de tokens.`);
    }
    let corpo: unknown;
    try {
      corpo = await chamar(ctx, operacao, caminho, { ...params, itensPorPagina: ITENS_POR_PAGINA, pagina });
    } catch (e) {
      // Algumas APIs respondem 404 para página depois da última (ou lista vazia).
      if (e instanceof NaoEncontrado) break;
      throw e;
    }
    const itens = listaDe(corpo);
    todos.push(...itens);
    const paginas = totalDePaginas(corpo, ITENS_POR_PAGINA);
    if (paginas !== null ? pagina >= paginas : itens.length < ITENS_POR_PAGINA) break;
    if (!itens.length) break;
  }
  return todos;
}

// ── Normalização ──────────────────────────────────────────────────────────────────────────────────────────

const CAMPOS_CODIGO = ['codigoProduto', 'produtoCodigo', 'codProduto', 'idProduto', 'codigo', 'produto', 'sku', 'id'];

/** Código do produto (SKU da grade) num registro de produto, saldo ou preço. */
export function codigoDe(o: Bruto): string {
  const v = campo(o, ...CAMPOS_CODIGO);
  return textoDe(v, 'codigo');
}

/** Registro do cadastro de produtos (um SKU: referência + cor + tamanho). */
export interface ItemCadastro {
  codigo: string;
  referencia: string;
  nome: string;
  cor: string;
  tamanho: string;
  marca: string;
  colecao: string;
  classe: string;
  codigosBarras: string[];
  ativo: boolean;
}

function codigosDeBarras(o: Bruto): string[] {
  const v = campo(o, 'codigosBarras', 'codigosDeBarras', 'codigoBarras', 'codigoDeBarras', 'barras', 'ean', 'gtin', 'eans');
  const lista = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return [...new Set(lista.map((c) => textoDe(c, 'codigo').replace(/\D/g, '')).filter((c) => c.length >= 8 && c.length <= 14))];
}

function ativoDe(o: Bruto): boolean {
  const inativo = campo(o, 'inativo', 'bloqueado', 'foraDeLinha');
  if (inativo === true || /^(s|sim|true|1)$/i.test(textoDe(inativo))) return false;
  const ativo = campo(o, 'ativo', 'situacao', 'status');
  if (ativo === undefined) return true;
  if (ativo === false) return false;
  return !/^(n|nao|não|false|0|i|inativo|bloqueado|cancelado|excluido|excluído)$/i.test(textoDe(ativo));
}

export function itemDoCadastro(o: Bruto): ItemCadastro | null {
  const codigo = codigoDe(o);
  if (!codigo) return null;
  return {
    codigo,
    referencia: textoDe(campo(o, 'referencia', 'ref', 'codigoReferencia', 'referenciaProduto'), 'codigo'),
    nome: textoDe(campo(o, 'descricao', 'descricaoProduto', 'nome', 'nomeProduto', 'descricaoReduzida')).slice(0, 200),
    cor: textoDe(campo(o, 'cor', 'corDescricao', 'descricaoCor', 'nomeCor')),
    tamanho: textoDe(campo(o, 'tamanho', 'tamanhoDescricao', 'tamanhodes', 'descricaoTamanho', 'tam')),
    marca: textoDe(campo(o, 'marca', 'marcaDescricao', 'descricaoMarca', 'nomeMarca')),
    colecao: textoDe(campo(o, 'colecao', 'colecaoDescricao', 'descricaoColecao')),
    classe: textoDe(campo(o, 'classe', 'classeDescricao', 'descricaoClasse', 'departamento', 'modelo', 'grupo')),
    codigosBarras: codigosDeBarras(o),
    ativo: ativoDe(o),
  };
}

/** Saldo de um registro de saldo: prefere o disponível, se vier. */
export function saldoDe(o: Bruto): number {
  return Math.floor(numero(campo(o, 'saldoDisponivel', 'disponivel', 'saldo', 'saldoAtual', 'quantidade', 'qtde', 'estoque', 'saldoEstoque')));
}

/** Saldos por código do produto (do registro de saldo da loja). */
export function saldosPorCodigo(registros: Bruto[], loja: string): Map<string, number> {
  const saldos = new Map<string, number>();
  for (const r of registros) {
    const codigo = codigoDe(r);
    if (!codigo) continue;
    const daLoja = textoDe(campo(r, 'loja', 'codigoLoja', 'lojaCodigo', 'empresa'), 'codigo');
    if (daLoja && loja && daLoja !== loja) continue;
    saldos.set(codigo, saldoDe(r));
  }
  return saldos;
}

export interface PrecoProduto {
  preco: number;
  precoDe?: number;
}

/** Preço vigente (promoção dentro da validade ganha) e o "de" quando há promoção. */
export function precoDoRegistro(o: Bruto, agora = new Date()): PrecoProduto | null {
  const normal = centavos(numero(campo(o, 'precoVenda', 'preco', 'valorVenda', 'valor', 'precoVarejo', 'precoTabela', 'precoNormal', 'vlrVenda')));
  const promocao = centavos(numero(campo(o, 'precoPromocional', 'precoPromocao', 'valorPromocao', 'valorPromocional', 'promocao', 'precoOferta')));
  const inicio = Date.parse(textoDe(campo(o, 'dataInicioPromocao', 'inicioPromocao', 'promocaoInicio', 'dataInicio')));
  const fim = Date.parse(textoDe(campo(o, 'dataFimPromocao', 'fimPromocao', 'promocaoFim', 'dataFim')));
  const vigente = (!Number.isFinite(inicio) || inicio <= agora.getTime()) && (!Number.isFinite(fim) || fim >= agora.getTime() - 86_400_000);
  if (promocao > 0 && vigente && (normal <= 0 || promocao < normal)) return { preco: promocao, ...(normal > promocao ? { precoDe: normal } : {}) };
  return normal > 0 ? { preco: normal } : null;
}

/** Preço por código; com vários registros do mesmo produto, o da loja vence. */
export function precosPorCodigo(registros: Bruto[], loja: string, agora = new Date()): Map<string, PrecoProduto> {
  const precos = new Map<string, PrecoProduto>();
  const daLoja = new Set<string>();
  for (const r of registros) {
    const codigo = codigoDe(r);
    const preco = codigo ? precoDoRegistro(r, agora) : null;
    if (!codigo || !preco) continue;
    const lojaDoRegistro = textoDe(campo(r, 'loja', 'codigoLoja', 'lojaCodigo', 'produtoLoja'), 'codigo');
    const ehDaLoja = !!loja && lojaDoRegistro === loja;
    if (daLoja.has(codigo) && !ehDaLoja) continue;
    precos.set(codigo, preco);
    if (ehDaLoja) daLoja.add(codigo);
  }
  return precos;
}

/** Fotos por referência (e cor, quando a foto é da cor). Só URLs (foto em base64 não serve para o catálogo). */
export function fotosPorReferencia(registros: Bruto[]): Map<string, { cor: string; url: string }[]> {
  const fotos = new Map<string, { cor: string; url: string }[]>();
  for (const r of registros) {
    const bruta = textoDe(campo(r, 'url', 'urlFoto', 'link', 'linkFoto', 'caminho', 'foto', 'imagem', 'urlImagem'));
    if (!/^(https?:)?\/\//i.test(bruta)) continue;
    const url = urlHttps(bruta);
    const referencia = textoDe(campo(r, 'referencia', 'ref'), 'codigo') || codigoDe(r);
    if (!url || !referencia) continue;
    const lista = fotos.get(referencia) ?? [];
    if (!lista.some((f) => f.url === url)) lista.push({ cor: textoDe(campo(r, 'cor', 'corDescricao', 'descricaoCor')), url });
    fotos.set(referencia, lista);
  }
  return fotos;
}

/** "CAMISETAS" -> "Camisetas". */
export function titulo(nome: string): string {
  return nome
    .toLowerCase()
    .split(' ')
    .map((p, i) => (i > 0 && ['e', 'de', 'da', 'do', 'das', 'dos', 'com'].includes(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(' ');
}

export function idCategoria(nome: string): string {
  const chave = nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();
  return `cl-${createHash('sha1').update(chave).digest('hex').slice(0, 12)}`;
}

/** Id do produto no Kentro Shop: a referência (as grades viram variações) ou, sem referência, o código. */
export const idProduto = (item: Pick<ItemCadastro, 'referencia' | 'codigo'>): string => (item.referencia ? `ref-${item.referencia}` : item.codigo);

const nomeVariacao = (i: Pick<ItemCadastro, 'cor' | 'tamanho' | 'codigo'>): string => [i.cor, i.tamanho].filter(Boolean).join(' / ') || i.codigo;

export function variacaoDe(item: ItemCadastro, preco: PrecoProduto, estoque: number, fotos: { cor: string; url: string }[] = []): Variacao {
  const atributos: Record<string, string> = {};
  if (item.cor) atributos.Cor = item.cor;
  if (item.tamanho) atributos.Tamanho = item.tamanho;
  const foto = fotos.find((f) => f.cor && item.cor && f.cor.toUpperCase() === item.cor.toUpperCase());
  return {
    id: item.codigo,
    sku: item.codigo,
    nome: nomeVariacao(item),
    atributos,
    preco: preco.preco,
    ...(preco.precoDe ? { precoDe: preco.precoDe } : {}),
    estoque,
    disponivel: estoque > 0,
    ...(foto ? { imagem: foto.url } : {}),
  };
}

/** Recalcula preço, estoque e disponibilidade do produto a partir das variações. */
export function consolidar(produto: Produto): Produto {
  if (!produto.variacoes.length) return produto;
  const ordem = (v: Variacao) => v.nome;
  produto.variacoes.sort((a, b) => ordem(a).localeCompare(ordem(b), 'pt-BR', { numeric: true }));
  const vendaveis = produto.variacoes.filter((v) => v.disponivel);
  const base = vendaveis.length ? vendaveis : produto.variacoes;
  const maisBarata = base.reduce((a, b) => (b.preco < a.preco ? b : a));
  produto.preco = maisBarata.preco;
  if (maisBarata.precoDe) produto.precoDe = maisBarata.precoDe;
  else delete produto.precoDe;
  produto.estoque = produto.variacoes.reduce((s, v) => s + Math.max(0, v.estoque ?? 0), 0);
  produto.disponivel = vendaveis.length > 0;
  const atributos = ['Cor', 'Tamanho'].filter((a) => produto.variacoes.some((v) => v.atributos[a]));
  produto.atributosVariacao = atributos;
  return produto;
}

function descricaoDe(item: ItemCadastro): string {
  return [item.marca ? `Marca: ${item.marca}` : '', item.colecao ? `Coleção: ${item.colecao}` : ''].filter(Boolean).join('\n');
}

/** Produto novo a partir do primeiro SKU da referência. */
export function produtoDe(item: ItemCadastro, fotos: { cor: string; url: string }[] = []): Produto {
  return {
    id: idProduto(item),
    sku: item.referencia || item.codigo,
    nome: item.nome || item.referencia || item.codigo,
    descricao: descricaoDe(item),
    imagens: fotos.map((f) => f.url).slice(0, 10),
    preco: 0,
    unidade: 'UN',
    estoque: 0,
    disponivel: false,
    categoriaIds: item.classe ? [idCategoria(item.classe)] : [],
    variacoes: [],
  };
}

/**
 * Produto simples (sem referência, ou referência com um só SKU sem cor nem tamanho): o próprio SKU, sem variação.
 * Com grade, as variações levam preço e estoque e o produto mostra a mais barata disponível.
 */
function simplificar(produto: Produto): Produto {
  const [unica] = produto.variacoes;
  if (produto.variacoes.length !== 1 || Object.keys(unica.atributos).length) return produto;
  return {
    ...produto,
    sku: unica.sku,
    preco: unica.preco,
    ...(unica.precoDe ? { precoDe: unica.precoDe } : {}),
    estoque: unica.estoque,
    disponivel: unica.disponivel,
    variacoes: [],
    atributosVariacao: [],
  };
}

export interface FontesCatalogo {
  cadastro: Bruto[];
  saldos: Map<string, number>;
  precos: Map<string, PrecoProduto>;
  fotos: Map<string, { cor: string; url: string }[]>;
  /** Imagens que a cópia anterior já tinha, por id do produto (as fotos são lidas só a partir da última cópia). */
  imagensAnteriores?: Map<string, { imagens: string[]; porVariacao: Map<string, string> }>;
}

/** Monta o catálogo: só SKUs ativos, com preço e saldo na loja. As grades da mesma referência viram um produto. */
export function montarCatalogo(f: FontesCatalogo): { produtos: ProdutoSincronizado[]; categorias: Categoria[] } {
  const porId = new Map<string, { produto: Produto; barras: Set<string> }>();
  const nomesCategoria = new Map<string, string>();
  for (const bruto of f.cadastro) {
    const item = itemDoCadastro(bruto);
    if (!item || !item.ativo) continue;
    const preco = f.precos.get(item.codigo);
    const estoque = f.saldos.get(item.codigo) ?? 0;
    if (!preco || estoque <= 0) continue;
    const id = idProduto(item);
    const anteriores = f.imagensAnteriores?.get(id);
    const novas = f.fotos.get(item.referencia || item.codigo) ?? [];
    const fotos = [...novas, ...(anteriores?.imagens ?? []).filter((u) => !novas.some((n) => n.url === u)).map((url) => ({ cor: '', url }))];
    let atual = porId.get(id);
    if (!atual) {
      atual = { produto: produtoDe(item, fotos), barras: new Set() };
      porId.set(id, atual);
    }
    if (atual.produto.variacoes.some((v) => v.id === item.codigo)) continue;
    const variacao = variacaoDe(item, preco, estoque, novas);
    const imagemAnterior = anteriores?.porVariacao.get(item.codigo);
    if (!variacao.imagem && imagemAnterior) variacao.imagem = imagemAnterior;
    atual.produto.variacoes.push(variacao);
    item.codigosBarras.forEach((c) => atual!.barras.add(c));
    if (item.classe) nomesCategoria.set(idCategoria(item.classe), titulo(item.classe).slice(0, 80));
  }
  const produtos = [...porId.values()].map(({ produto, barras }) => {
    const pronto = simplificar(consolidar(produto));
    const codigos = [...barras];
    const termos = [...pronto.variacoes.map((v) => v.sku), ...codigos].join(' ').slice(0, 2000);
    return { produto: pronto, ...(termos ? { termos } : {}), ...(codigos.length === 1 ? { codigoBarras: codigos[0] } : {}) };
  });
  const usadas = new Set(produtos.flatMap((p) => p.produto.categoriaIds));
  const categorias = [...nomesCategoria].filter(([id]) => usadas.has(id)).map(([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  return { produtos, categorias };
}

/**
 * Aplica saldos novos nos produtos da cópia. Devolve os produtos que mudaram e os códigos com estoque que não
 * estão em nenhum deles (SKU que voltou a ter estoque ou chegou depois da última cópia completa).
 */
export function aplicarSaldos(produtos: Produto[], saldos: Map<string, number>): { alterados: Produto[]; faltando: string[] } {
  const alterados = new Map<string, Produto>();
  const achados = new Set<string>();
  for (const original of produtos) {
    const produto: Produto = JSON.parse(JSON.stringify(original));
    let mudou = false;
    if (produto.variacoes.length) {
      for (const v of produto.variacoes) {
        const saldo = saldos.get(v.sku);
        if (saldo === undefined) continue;
        achados.add(v.sku);
        if (v.estoque !== saldo) {
          v.estoque = saldo;
          v.disponivel = saldo > 0;
          mudou = true;
        }
      }
      if (mudou) consolidar(produto);
    } else {
      const saldo = saldos.get(produto.sku);
      if (saldo !== undefined) {
        achados.add(produto.sku);
        if (produto.estoque !== saldo) {
          produto.estoque = saldo;
          produto.disponivel = saldo > 0;
          mudou = true;
        }
      }
    }
    if (mudou) alterados.set(produto.id, produto);
  }
  const faltando = [...saldos].filter(([codigo, saldo]) => saldo > 0 && !achados.has(codigo)).map(([codigo]) => codigo);
  return { alterados: [...alterados.values()], faltando };
}

/** Acrescenta um SKU novo ao produto da referência (ou cria o produto). Produto simples vira produto com grade. */
export function incluirSku(existente: Produto | null, item: ItemCadastro, preco: PrecoProduto, estoque: number): Produto {
  const nova = variacaoDe(item, preco, estoque);
  if (!existente) return simplificar(consolidar({ ...produtoDe(item), variacoes: [nova] }));
  const produto: Produto = JSON.parse(JSON.stringify(existente));
  if (!produto.variacoes.length) {
    // Era simples (um SKU sem grade): o SKU antigo vira a primeira variação.
    produto.variacoes.push({
      id: produto.sku,
      sku: produto.sku,
      nome: produto.sku,
      atributos: {},
      preco: produto.preco,
      ...(produto.precoDe ? { precoDe: produto.precoDe } : {}),
      estoque: produto.estoque,
      disponivel: produto.disponivel,
    });
    produto.sku = item.referencia || produto.sku;
  }
  produto.variacoes = produto.variacoes.filter((v) => v.id !== nova.id).concat(nova);
  return consolidar(produto);
}

// ── Datas ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Data e hora de Brasília no formato do ERP (2026-12-01T08:30:00). */
export function dataHoraErp(d: Date): string {
  const local = new Date(d.getTime() - 3 * 3600_000);
  return local.toISOString().slice(0, 19);
}

export const dataErp = (d: Date): string => dataHoraErp(d).slice(0, 10);

// ── Credenciais ───────────────────────────────────────────────────────────────────────────────────────────

function loja(ctx: CtxConector): string {
  return (ctx.credenciais.loja ?? '').trim();
}

const ligado = (c: Record<string, string>, chave: string): boolean => (c[chave] ?? 'sim') !== 'nao';

function copia(ctx: CtxConector): CatalogoLocal {
  if (!ctx.catalogoLocal) throw new RecusadoPelaPlataforma('O catálogo sincronizado não está disponível agora.');
  return ctx.catalogoLocal;
}

/** Todos os produtos da cópia (leitura no banco do Kentro Shop, sem tokens). */
async function todosDaCopia(local: CatalogoLocal): Promise<Produto[]> {
  const todos: Produto[] = [];
  for (let pagina = 1; ; pagina++) {
    const p = await local.produtos({ pagina, porPagina: 1000 });
    todos.push(...p.itens);
    if (!p.temMais) return todos;
  }
}

/** Fotos novas desde a última cópia. Rota não liberada para a chave: segue sem fotos novas. */
async function lerFotos(ctx: CtxConector, desde: string): Promise<Bruto[]> {
  try {
    return await lerTodas(ctx, 'fotos', `/api/v1/produtos/fotos/${desde}`);
  } catch (e) {
    if (e instanceof NaoEncontrado || e instanceof CredencialInvalida) return [];
    throw e;
  }
}

const MENSAGEM_CHAVE =
  'O DS Connect recusou a chave. Confira a API Key (ela aparece uma única vez, na criação) e se a rota está liberada para ela. A Data System só aceita chamadas vindas do Brasil: se a chave funciona na tela Testar API Key do portal, o servidor do Kentro Shop pode estar fora do país.';

// ── Conector ──────────────────────────────────────────────────────────────────────────────────────────────

export const conectorDsConnect: Conector = {
  id: 'dsconnect',
  nome: 'DS Connect (ERP Data System)',
  // A Data System limita chamadas por minuto (número não publicado): ritmo conservador; o 429 é respeitado.
  ritmo: { porSegundo: 1, rajada: 3 },
  timeoutMs: 30_000,
  // Cópia completa uma vez por dia; saldos que movimentaram a cada 15 min (1 token por rodada).
  sincronizacao: { minutos: 24 * 60 },
  atualizacao: { minutos: 15 },
  capacidades: {
    buscaTextual: true,
    categorias: true,
    variacoes: true,
    estoque: true,
    relacionados: false,
    cotarFrete: false,
    criarPedido: false,
    oauth: false,
    historicoCliente: true,
  },
  camposDeCredencial: [
    {
      chave: 'url_api',
      rotulo: 'Endereço da API',
      tipo: 'url',
      obrigatorio: true,
      ajuda: 'Endereço do DS Connect informado pela Data System (o mesmo do openapi.json baixado no Portal do Cliente), começando com https://.',
    },
    {
      chave: 'api_key',
      rotulo: 'API Key',
      tipo: 'segredo',
      obrigatorio: true,
      ajuda: 'Chave criada no Portal do Cliente da Data System, com as rotas de produtos, preços, saldos e fotos liberadas para a loja abaixo. Ela aparece uma única vez.',
    },
    { chave: 'loja', rotulo: 'Código da loja no ERP', tipo: 'texto', obrigatorio: true, ajuda: 'A loja de onde vêm o estoque e o preço (precisa estar liberada na chave).' },
    {
      chave: 'fotos',
      rotulo: 'Fotos dos produtos',
      tipo: 'select',
      obrigatorio: false,
      opcoes: [
        { valor: 'sim', rotulo: 'Buscar no DS Connect' },
        { valor: 'nao', rotulo: 'Não buscar (economiza tokens)' },
      ],
      ajuda: 'As fotos são lidas uma vez e, depois, só as alteradas desde a última cópia.',
    },
    {
      chave: 'historico',
      rotulo: 'Compras anteriores do cliente',
      tipo: 'select',
      obrigatorio: false,
      opcoes: [
        { valor: 'sim', rotulo: 'Consultar pelo CPF' },
        { valor: 'nao', rotulo: 'Não consultar' },
      ],
      ajuda: 'Quando a Kentro tem o CPF do contato, o atendimento mostra os endereços e as compras dos últimos 24 meses (2 tokens por consulta).',
    },
  ],

  validarCredenciais(c) {
    if (!/^[A-Za-z0-9_.-]{1,20}$/.test((c.loja ?? '').trim())) return 'O código da loja no ERP só pode ter letras, números, _, . e - (até 20).';
    if (/\s/.test((c.api_key ?? '').trim())) return 'A API Key não pode ter espaços.';
    return null;
  },

  async testarConexao(ctx) {
    let registro: Bruto | undefined;
    try {
      registro = listaDe(await chamar(ctx, 'testar_conexao', '/api/v1/lojas', { codigo: loja(ctx), itensPorPagina: 1, pagina: 1 }))[0];
    } catch (e) {
      if (e instanceof CredencialInvalida) return { ok: false, mensagem: MENSAGEM_CHAVE };
      throw e;
    }
    if (!registro) return { ok: false, mensagem: `O DS Connect respondeu, mas a loja ${loja(ctx)} não está liberada nesta chave.` };
    const nomeLoja = textoDe(campo(registro, 'nomeFantasia', 'fantasia', 'nome', 'descricao', 'razaoSocial')) || `Loja ${loja(ctx)}`;
    const { sincronizadoEm, total } = await copia(ctx).estado();
    if (!sincronizadoEm) return { ok: false, mensagem: `DS Connect conectado (${nomeLoja}), mas os produtos ainda não foram sincronizados. Clique em "Sincronizar agora".` };
    if (!total) return { ok: false, mensagem: `DS Connect conectado (${nomeLoja}), mas nenhum produto ativo com preço e estoque na loja foi encontrado.` };
    return { ok: true, nomeLoja: `${nomeLoja} (${total} ${total === 1 ? 'produto' : 'produtos'})` };
  },

  async lerCatalogoCompleto(ctx) {
    const codigoLoja = loja(ctx);
    const local = copia(ctx);
    const { sincronizadoEm } = await local.estado();
    // Saldo primeiro: só com estoque na loja o produto entra.
    const saldos = saldosPorCodigo(await lerTodas(ctx, 'saldos', '/api/v2/saldos', { loja: codigoLoja, comEstoqueApenas: true }), codigoLoja);
    if (!saldos.size) return { produtos: [], categorias: [] };
    const precos = precosPorCodigo(await lerTodas(ctx, 'precos', '/api/v1/produtos/preco', { lojas: codigoLoja }), codigoLoja);
    const cadastro = await lerTodas(ctx, 'produtos', '/api/v1/produtos', { loja: codigoLoja });

    let fotos = new Map<string, { cor: string; url: string }[]>();
    let imagensAnteriores: FontesCatalogo['imagensAnteriores'];
    if (ligado(ctx.credenciais, 'fotos')) {
      // Depois da primeira cópia, só as fotos alteradas desde a anterior (um dia de folga); as outras vêm da cópia.
      const desde = sincronizadoEm ? dataErp(new Date(sincronizadoEm.getTime() - 86_400_000)) : DATA_INICIAL_FOTOS;
      fotos = fotosPorReferencia(await lerFotos(ctx, desde));
      if (sincronizadoEm) {
        imagensAnteriores = new Map(
          (await todosDaCopia(local)).map((p) => [
            p.id,
            { imagens: p.imagens, porVariacao: new Map(p.variacoes.filter((v) => v.imagem).map((v) => [v.id, v.imagem!])) },
          ]),
        );
      }
    }
    return montarCatalogo({ cadastro, saldos, precos, fotos, imagensAnteriores });
  },

  async lerAlteracoes(ctx, desde) {
    const codigoLoja = loja(ctx);
    const local = copia(ctx);
    const saldos = saldosPorCodigo(
      await lerTodas(ctx, 'saldos_movimentados', '/api/v1/saldos/movimentados', { loja: codigoLoja, dataHora: dataHoraErp(desde) }),
      codigoLoja,
    );
    if (!saldos.size) return [];
    const daCopia = local.produtosComSku ? await local.produtosComSku([...saldos.keys()]) : await todosDaCopia(local);
    const { alterados, faltando } = aplicarSaldos(daCopia, saldos);
    const porId = new Map(alterados.map((p) => [p.id, p]));

    // SKU com estoque fora da cópia: cadastro e preço direto pelo código (2 tokens cada), até um limite por rodada.
    for (const codigo of faltando.slice(0, MAX_NOVOS_POR_RODADA)) {
      let item: ItemCadastro | null = null;
      try {
        item = itemDoCadastro(registroDe(await chamar(ctx, 'produto', `/api/v1/produtos/${encodeURIComponent(codigoLoja)}/${encodeURIComponent(codigo)}`)) ?? {});
      } catch (e) {
        if (e instanceof NaoEncontrado) continue;
        throw e;
      }
      if (!item || !item.ativo) continue;
      const preco = precosPorCodigo(listaDe(await chamar(ctx, 'preco_produto', '/api/v1/produtos/preco', { lojas: codigoLoja, produto: codigo })), codigoLoja).get(codigo);
      if (!preco) continue;
      const id = idProduto(item);
      const existente = porId.get(id) ?? (await local.produto(id));
      porId.set(id, incluirSku(existente, item, preco, saldos.get(codigo)!));
    }
    return [...porId.values()].map((produto) => ({ produto, termos: produto.variacoes.map((v) => v.sku).join(' ') || undefined }));
  },

  async historicoDoCliente(ctx, consulta): Promise<HistoricoCliente | null> {
    if (!ligado(ctx.credenciais, 'historico')) return null;
    const documento = (consulta.documento ?? '').replace(/\D/g, '');
    if (documento.length !== 11 && documento.length !== 14) return null;
    let cliente: Bruto | undefined;
    try {
      cliente = registroDe(await chamar(ctx, 'cliente_cpf', `/api/v1/clientes/cpfCnpj/${documento}`));
    } catch (e) {
      if (e instanceof NaoEncontrado) return null;
      throw e;
    }
    if (!cliente) return null;
    const enderecos = [cliente, ...listaDe(campo(cliente, 'enderecos', 'endereco') ?? [])]
      .map((e) => ({
        cep: textoDe(campo(e, 'cep')).replace(/\D/g, ''),
        estado: textoDe(campo(e, 'uf', 'estado')).slice(0, 2).toUpperCase(),
        cidade: textoDe(campo(e, 'cidade', 'municipio')),
        bairro: textoDe(campo(e, 'bairro')),
        rua: textoDe(campo(e, 'logradouro', 'endereco', 'rua')),
        numero: textoDe(campo(e, 'numero', 'numeroEndereco')),
        complemento: textoDe(campo(e, 'complemento')) || undefined,
      }))
      .filter((e) => e.rua && e.cep.length === 8);

    let vendas: Bruto[] = [];
    if (documento.length === 11) {
      try {
        vendas = listaDe(await chamar(ctx, 'compras_cliente', `/api/v1/vendas-exceto-crediario/cpf/${documento}`));
      } catch (e) {
        if (!(e instanceof NaoEncontrado)) throw e;
      }
    }
    const local = ctx.catalogoLocal;
    const codigos = vendas.flatMap((v) => listaDe(campo(v, 'itens', 'produtos', 'items') ?? []).map(codigoDe)).filter(Boolean);
    const daCopia = local?.produtosComSku && codigos.length ? await local.produtosComSku(codigos) : [];
    const produtoDoSku = new Map<string, Produto>();
    for (const p of daCopia) {
      produtoDoSku.set(p.sku, p);
      for (const v of p.variacoes) produtoDoSku.set(v.sku, p);
    }
    const pedidos = vendas.slice(0, 10).map((v) => ({
      numero: textoDe(campo(v, 'codigo', 'numero', 'numeroVenda', 'id'), 'codigo'),
      data: textoDe(campo(v, 'dataVenda', 'data', 'dataEmissao')),
      total: centavos(numero(campo(v, 'valorTotal', 'total', 'valorLiquido', 'valor'))),
      itens: listaDe(campo(v, 'itens', 'produtos', 'items') ?? []).map((i) => {
        const sku = codigoDe(i);
        const produto = produtoDoSku.get(sku);
        const variacao = produto?.variacoes.find((x) => x.sku === sku);
        return {
          sku,
          nome: textoDe(campo(i, 'descricao', 'descricaoProduto', 'nome')) || produto?.nome || sku,
          quantidade: Math.max(1, Math.round(numero(campo(i, 'quantidade', 'qtde', 'qtd')))),
          ...(produto ? { produtoId: produto.id } : {}),
          ...(variacao ? { variacaoId: variacao.id } : {}),
        };
      }),
    }));
    return {
      nome: textoDe(campo(cliente, 'nome', 'razaoSocial', 'nomeCliente')),
      ...(textoDe(campo(cliente, 'email', 'eMail')) ? { email: textoDe(campo(cliente, 'email', 'eMail')) } : {}),
      enderecos,
      pedidos,
    };
  },

  listarCategorias: async (ctx) => copia(ctx).categorias(),
  listarProdutos: async (ctx, filtro) => copia(ctx).produtos(filtro),
  obterProduto: async (ctx, id) => copia(ctx).produto(id.trim()),
};
