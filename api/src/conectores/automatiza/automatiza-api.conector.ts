import { Categoria, DocumentoFiscal, FormaPagamento, PedidoCriado, PedidoParaCriar, Produto, SituacaoPedido } from '../../contratos/modelo';
import { CampoCredencial, CatalogoLocal, Conector, CtxConector, ProdutoSincronizado } from '../nucleo/conector';
import { CredencialInvalida, NaoEncontrado, RecusadoPelaPlataforma } from '../nucleo/erros';
import { camposFtpFotos, destinoFtp, lerCredenciaisFtp } from '../nucleo/ftp';
import { cpfValido } from '../../sessoes/cpf';
import { conferirPedido, grupoForaDaVenda, ItemConferido, idCategoria, textoBanco, titulo } from './automatiza.conector';

// ERP Automatiza pela API de e-commerce (REST, /api/v1), no lugar das views do MySQL. Toda chamada leva a chave do
// parceiro (X-Api-Key, um GUID gerado no ERP em Cadastro › Parceiro e-Commerce) e o CNPJ da loja (X-CNPJ): a chave só
// vale na loja onde foi gerada e cada parceiro só enxerga os próprios pedidos.
// Catálogo: a API copia os produtos (ativos, liberados para a plataforma escolhida) de hora em hora e, entre uma cópia
// e outra, aplica só os saldos e preços que mudaram (rotas leves, filtradas pela data de alteração).
// Pedido: POST /orders com codigoEcommerce = a sessão do Kentro Shop (reenviar não duplica). A API não avisa quando o
// pedido muda de etapa: a situação é consultada quando alguém pede.
// Os ids dos produtos (o código da mercadoria) e das categorias (o subgrupo) são os mesmos do conector de banco: trocar
// de um para o outro não quebra links nem carrinhos.

type Bruto = Record<string, unknown>;

/** Itens por página (a documentação limita a 100 nas rotas de classificação e de pedidos; usamos o mesmo em todas). */
export const POR_PAGINA = 100;
/** Proteção: acima disso a leitura para com erro (100 mil produtos). */
export const MAX_PAGINAS = 1000;
/** Plataforma padrão do filtro de produtos: o que a farmácia liberou para e-commerce (o pedido de produto não liberado volta com erro). */
const PLATAFORMA_PADRAO = 'Ecommerce';
const PLATAFORMAS = ['Ecommerce', 'Delivery', 'FarmaciasApp', 'IFood', 'Rappi', 'ConsultaRemedio', 'CommercePlus'];
const SEM_FILTRO = 'todas';
const NOME_ITEM_ENTREGA = 'SERVICO DE ENTREGA';
/** A loja grava a hora de Brasília (as datas da API não têm fuso). */
const FUSO_LOJA_MS = -3 * 3600_000;

const texto = (v: unknown): string => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const numero = (v: unknown): number => {
  const n = Number(texto(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const centavos = (n: number): number => Math.round(n * 100) / 100;
const digitos = (v: unknown): string => String(v ?? '').replace(/\D/g, '');
const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;

/** Data e hora da loja no formato da API (2026-12-01T08:30:00). */
export function dataHoraLoja(d: Date): string {
  return new Date(d.getTime() + FUSO_LOJA_MS).toISOString().slice(0, 19);
}

/** CNPJ com os dígitos verificadores certos (só números, 14 dígitos, não todos iguais). */
export function cnpjValido(cnpj: string): boolean {
  const d = digitos(cnpj);
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const digito = (ate: number) => {
    const pesos = ate === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const soma = pesos.reduce((s, p, i) => s + p * Number(d[i]), 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(12) === Number(d[12]) && digito(13) === Number(d[13]);
}

// ── Chamadas ──────────────────────────────────────────────────────────────────────────────────────────────

/** Endereço base sem barra no fim e sem /api/v1 (as rotas já trazem a versão). */
export function baseDaApi(credenciais: Record<string, string>): string {
  return (credenciais.url_api ?? '').trim().replace(/\/+$/, '').replace(/\/api(\/v\d+)?$/i, '');
}

type Valor = string | number | boolean | undefined;
type Params = Record<string, Valor | Valor[]>;

interface Opcoes {
  metodo?: 'GET' | 'POST';
  params?: Params;
  corpo?: unknown;
}

async function chamar(ctx: CtxConector, operacao: string, caminho: string, opcoes: Opcoes = {}): Promise<unknown> {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(opcoes.params ?? {})) {
    // Listas: o parâmetro repetido (?eans=1&eans=2), como a API pede.
    for (const item of Array.isArray(v) ? v : [v]) if (item !== undefined && item !== '') query.append(k, String(item));
  }
  const resposta = await ctx.http.requisitar({
    metodo: opcoes.metodo ?? 'GET',
    url: `${baseDaApi(ctx.credenciais)}/api/v1${caminho}${query.size ? `?${query}` : ''}`,
    operacao,
    cabecalhos: { 'X-Api-Key': (ctx.credenciais.api_key ?? '').trim(), 'X-CNPJ': digitos(ctx.credenciais.cnpj) },
    ...(opcoes.corpo !== undefined ? { corpo: opcoes.corpo } : {}),
  });
  if (typeof resposta.corpo === 'string') {
    throw new RecusadoPelaPlataforma('O endereço não respondeu como a API de e-commerce da Automatiza. Confira o Endereço da API.');
  }
  return resposta.corpo;
}

const registros = (corpo: unknown): Bruto[] => {
  const dados = corpo && typeof corpo === 'object' && !Array.isArray(corpo) ? (corpo as Bruto).data : corpo;
  return Array.isArray(dados) ? dados.filter((i): i is Bruto => !!i && typeof i === 'object') : [];
};

/** Todas as páginas de uma lista ({ pageIndex, pageSize, count, data }, pageIndex a partir de 0). */
export async function lerTodas(ctx: CtxConector, operacao: string, caminho: string, params: Params = {}): Promise<Bruto[]> {
  const todos: Bruto[] = [];
  for (let pagina = 0; ; pagina++) {
    if (pagina >= MAX_PAGINAS) {
      throw new RecusadoPelaPlataforma(`A lista ${operacao} da Automatiza passou de ${MAX_PAGINAS} páginas: a leitura parou.`);
    }
    const corpo = await chamar(ctx, operacao, caminho, { params: { ...params, PageSize: POR_PAGINA, PageIndex: pagina } });
    const itens = registros(corpo);
    todos.push(...itens);
    const total = numero((corpo as Bruto | null)?.count);
    if (itens.length < POR_PAGINA || (total > 0 && todos.length >= total)) return todos;
  }
}

// ── Produtos ──────────────────────────────────────────────────────────────────────────────────────────────

export interface PrecoProduto {
  preco: number;
  precoDe?: number;
}

/**
 * Preço de venda e o "de" quando há promoção. A promoção vem como preço (precoVendaPromocao) e como desconto em reais
 * (descontoMonetario); vale o preço promocional e, sem ele, o desconto.
 */
export function precoDoRegistro(r: Bruto): PrecoProduto | null {
  const venda = centavos(numero(r.precoVenda));
  const promocao = centavos(numero(r.precoVendaPromocao));
  const desconto = centavos(numero(r.descontoMonetario));
  const efetivo = promocao > 0 && (venda <= 0 || promocao < venda) ? promocao : desconto > 0 && desconto < venda ? centavos(venda - desconto) : venda;
  if (!(efetivo > 0)) return null;
  return { preco: efetivo, ...(venda > efetivo ? { precoDe: venda } : {}) };
}

const ativo = (r: Bruto): boolean => texto(r.situacao).toUpperCase() === 'ATIVO';
const codigoDe = (r: Bruto): string => {
  const codigo = texto(r.codigo);
  return /^\d{1,18}$/.test(codigo) ? codigo : '';
};
const eanDe = (r: Bruto): string => {
  const ean = digitos(r.ean);
  return ean.length >= 8 && ean.length <= 14 ? ean : '';
};

/**
 * Produto da API no formato do contrato. Fica de fora (null): inativo, sem estoque, sem preço, grupo de uso interno e
 * medicamento de controle especial. A API só diz se é controlado (sem o tipo de controle): psicotrópico não pode ser
 * vendido a distância (RDC 44/2009) e não dá para separar os antimicrobianos, então todos os controlados ficam de fora.
 */
export function produtoDaApi(r: Bruto): ProdutoSincronizado | null {
  const id = codigoDe(r);
  const nome = texto(r.descricao).slice(0, 200);
  if (!id || !nome || !ativo(r)) return null;
  if (r.controleEspecial === true || texto(r.controleEspecial).toLowerCase() === 'true') return null;
  if (grupoForaDaVenda(texto(r.descricaoGrupoPrincipal), texto(r.descricaoSubgrupo))) return null;
  const preco = precoDoRegistro(r);
  const estoque = Math.floor(numero(r.estoque));
  if (!preco || estoque <= 0) return null;
  const laboratorio = texto(r.descricaoLaboratorio);
  const marca = texto(r.descricaoMarca);
  const subgrupo = texto(r.descricaoSubgrupo);
  const ean = eanDe(r);
  const produto: Produto = {
    id,
    // O código da mercadoria é o que o ERP usa no pedido (codigoMercadoria).
    sku: id,
    nome,
    descricao: [laboratorio ? `Laboratório: ${laboratorio}` : '', marca && marca !== laboratorio ? `Marca: ${marca}` : ''].filter(Boolean).join('\n'),
    imagens: [],
    preco: preco.preco,
    ...(preco.precoDe ? { precoDe: preco.precoDe } : {}),
    unidade: 'UN',
    estoque,
    disponivel: true,
    categoriaIds: subgrupo ? [idCategoria(subgrupo)] : [],
    variacoes: [],
  };
  return { produto, ...(ean ? { termos: ean, codigoBarras: ean } : {}) };
}

/** Categorias (subgrupos) dos produtos que entraram, em ordem alfabética. */
export function categoriasDaApi(brutos: Bruto[], usadas: Set<string>): Categoria[] {
  const porId = new Map<string, Categoria>();
  for (const r of brutos) {
    const subgrupo = texto(r.descricaoSubgrupo);
    const id = subgrupo ? idCategoria(subgrupo) : '';
    if (id && usadas.has(id) && !porId.has(id)) porId.set(id, { id, nome: titulo(subgrupo).slice(0, 80) });
  }
  return [...porId.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

/** Filtro de plataforma da listagem: a escolhida na integração (padrão Ecommerce) ou nenhum. */
function filtroPlataforma(c: Record<string, string>): string | undefined {
  const escolhida = (c.plataforma ?? '').trim() || PLATAFORMA_PADRAO;
  return escolhida === SEM_FILTRO ? undefined : escolhida;
}

/**
 * Aplica saldos e preços que mudaram nos produtos da cópia. Devolve só os que mudaram (o EAN que veio na rota de saldo ou
 * de preço volta para a busca, que a atualização parcial recalcula).
 */
export function aplicarAlteracoes(produtos: Produto[], saldos: Map<string, number>, precos: Map<string, PrecoProduto | null>, eans: Map<string, string>): ProdutoSincronizado[] {
  const alterados: ProdutoSincronizado[] = [];
  for (const original of produtos) {
    const p: Produto = JSON.parse(JSON.stringify(original));
    let mudou = false;
    const saldo = saldos.get(p.sku);
    if (saldo !== undefined && (p.estoque !== saldo || p.disponivel !== saldo > 0)) {
      p.estoque = saldo;
      p.disponivel = saldo > 0;
      mudou = true;
    }
    if (precos.has(p.sku)) {
      const preco = precos.get(p.sku);
      if (!preco) {
        // Sem preço (ou inativo na tabela de preços): sai da venda até a próxima cópia completa.
        if (p.disponivel) mudou = true;
        p.disponivel = false;
      } else if (p.preco !== preco.preco || (p.precoDe ?? 0) !== (preco.precoDe ?? 0)) {
        p.preco = preco.preco;
        if (preco.precoDe) p.precoDe = preco.precoDe;
        else delete p.precoDe;
        mudou = true;
      }
    }
    if (!mudou) continue;
    const ean = eans.get(p.sku);
    alterados.push({ produto: p, ...(ean ? { termos: ean, codigoBarras: ean } : {}) });
  }
  return alterados;
}

// ── Pedido ────────────────────────────────────────────────────────────────────────────────────────────────

const FORMAS: FormaPagamento[] = ['dinheiro', 'cartao', 'pix'];
/** Como a forma vai para o ERP (campo forma, até 25). */
const FORMA_ERP: Record<FormaPagamento, string> = { dinheiro: 'DINHEIRO', cartao: 'CARTAO', pix: 'PIX' };
const NOME_DA_FORMA: Record<FormaPagamento, string> = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'PIX' };

export interface EnderecoRetirada {
  cep: string;
  logradouro: string;
  numero: string;
  bairro: string;
  cidade: string;
  uf: string;
}

export interface ConfigPedidoApi {
  /** Vazio = o ERP grava o nome do parceiro. */
  canal: string;
  /** Código da condição de pagamento no ERP por forma ("0" = sem condição). */
  condicoes: Record<FormaPagamento, string>;
  /** Código da mercadoria do serviço de entrega; 0 = a taxa vai em valorFrete. */
  itemEntrega: number;
  /** Endereço da loja, para pedido de retirada (a API exige endereço em todo pedido). */
  retirada: EnderecoRetirada | null;
}

export function camposPedidoApi(): CampoCredencial[] {
  const condicao = (forma: FormaPagamento): CampoCredencial => ({
    chave: `condicao_${forma}`,
    rotulo: `Pedidos: condição de pagamento ${NOME_DA_FORMA[forma]}`,
    tipo: 'texto',
    obrigatorio: false,
    ajuda: `Código numérico da condição de pagamento ${NOME_DA_FORMA[forma]} no ERP (a farmácia passa a lista). Vazio = 0, sem condição.`,
  });
  return [
    { chave: 'pedido_canal', rotulo: 'Pedidos: canal de venda', tipo: 'texto', obrigatorio: false, ajuda: 'O canal combinado com a farmácia (ex.: SITE). Vazio = o nome do parceiro no ERP.' },
    condicao('dinheiro'),
    condicao('cartao'),
    condicao('pix'),
    {
      chave: 'pedido_item_entrega',
      rotulo: 'Pedidos: código do serviço de entrega',
      tipo: 'texto',
      obrigatorio: false,
      ajuda: 'Código da mercadoria "SERVICO DE ENTREGA" no ERP. Na entrega, a taxa vai como esse item do pedido. Vazio = a taxa vai no valor do frete.',
    },
  ];
}

/** Campos de cada unidade (filial): o CNPJ, a chave gerada no ERP daquela filial e o endereço dela. */
export function camposUnidadeApi(): CampoCredencial[] {
  return [
    { chave: 'cnpj', rotulo: 'CNPJ da filial', tipo: 'texto', obrigatorio: true, ajuda: 'De onde vêm o estoque e o preço desta filial e para onde vão os pedidos dela. Com ou sem pontuação.' },
    {
      chave: 'api_key',
      rotulo: 'Chave de integração da filial',
      tipo: 'segredo',
      obrigatorio: true,
      ajuda: 'Gerada pela farmácia no ERP desta filial, em Cadastro › Parceiro e-Commerce › Gerar nova chave. A chave vale só na filial onde foi gerada.',
    },
    { chave: 'retirada_cep', rotulo: 'CEP da filial', tipo: 'texto', obrigatorio: false, ajuda: 'Endereço da filial, usado nos pedidos de retirada e do totem: a API exige um endereço em todo pedido.' },
    { chave: 'retirada_logradouro', rotulo: 'Rua', tipo: 'texto', obrigatorio: false },
    { chave: 'retirada_numero', rotulo: 'Número', tipo: 'texto', obrigatorio: false },
    { chave: 'retirada_bairro', rotulo: 'Bairro', tipo: 'texto', obrigatorio: false },
    { chave: 'retirada_cidade', rotulo: 'Cidade', tipo: 'texto', obrigatorio: false },
    { chave: 'retirada_uf', rotulo: 'UF', tipo: 'texto', obrigatorio: false, ajuda: 'Sigla do estado, com 2 letras.' },
  ];
}

/** Configuração do pedido conferida; texto = o que está errado. */
export function lerConfigPedidoApi(c: Record<string, string>): ConfigPedidoApi | string {
  const canal = (c.pedido_canal ?? '').trim();
  if (canal.length > 100) return 'O canal de venda pode ter até 100 caracteres.';
  const condicoes = {} as Record<FormaPagamento, string>;
  for (const forma of FORMAS) {
    const valor = (c[`condicao_${forma}`] ?? '').trim();
    if (valor && !/^\d{1,9}$/.test(valor)) return `A condição de pagamento ${NOME_DA_FORMA[forma]} precisa ser o código numérico do ERP.`;
    condicoes[forma] = valor ? String(Number(valor)) : '0';
  }
  const itemEntrega = (c.pedido_item_entrega ?? '').trim();
  if (itemEntrega && !/^[1-9]\d{0,8}$/.test(itemEntrega)) return 'O código do serviço de entrega precisa ser o código numérico da mercadoria no ERP.';

  const r = {
    cep: digitos(c.retirada_cep),
    logradouro: (c.retirada_logradouro ?? '').trim(),
    numero: (c.retirada_numero ?? '').trim(),
    bairro: (c.retirada_bairro ?? '').trim(),
    cidade: (c.retirada_cidade ?? '').trim(),
    uf: (c.retirada_uf ?? '').trim().toUpperCase(),
  };
  const algum = Object.values(r).some(Boolean);
  if (algum) {
    if (r.cep.length !== 8) return 'O CEP da filial precisa ter 8 dígitos.';
    if (!r.logradouro || !r.bairro || !r.cidade) return 'No endereço da filial, preencha rua, bairro e cidade.';
    if (!/^[A-Z]{2}$/.test(r.uf)) return 'A UF da filial é a sigla do estado, com 2 letras.';
  }
  return { canal, condicoes, itemEntrega: itemEntrega ? Number(itemEntrega) : 0, retirada: algum ? r : null };
}

/** Documento do cliente só com os dígitos verificadores certos: um CPF errado faria o ERP recusar o pedido inteiro. */
const documentoValido = (doc: unknown): string => {
  const d = digitos(doc);
  return (d.length === 11 && cpfValido(d)) || (d.length === 14 && cnpjValido(d)) ? d : '';
};

/** Corpo do POST /orders. Os valores são conferidos antes (nada vai para a API se algo estiver errado). */
export function corpoDoPedido(pedido: PedidoParaCriar, config: ConfigPedidoApi): Record<string, unknown> {
  const conferido = conferirPedido(pedido);
  const { desconto, total } = conferido;
  const pagamento = pedido.pagamento!;
  const entrega = pedido.entrega.tipo === 'entrega' ? pedido.entrega.endereco : undefined;
  if (pedido.entrega.tipo === 'entrega' && !entrega) throw new RecusadoPelaPlataforma('O pedido de entrega está sem o endereço.');
  if (!entrega && !config.retirada) {
    throw new RecusadoPelaPlataforma('Falta o endereço da filial para pedidos de retirada (aba Integração, unidades): a API do ERP exige um endereço em todo pedido.');
  }

  // Entrega com taxa: vai como o item "SERVICO DE ENTREGA" (sem desconto), como a loja lança no balcão; o frete fica 0
  // para a taxa não ser cobrada duas vezes.
  const comItemEntrega = !!entrega && config.itemEntrega > 0 && conferido.frete > 0;
  const itens: ItemConferido[] = comItemEntrega
    ? [
        ...conferido.itens,
        { codigo: config.itemEntrega, nome: NOME_ITEM_ENTREGA, quantidade: 1, preco: conferido.frete, bruto: conferido.frete, desconto: 0, liquido: conferido.frete },
      ]
    : conferido.itens;
  const frete = comItemEntrega ? 0 : conferido.frete;

  const trocoPara = pagamento.forma === 'dinheiro' && pagamento.trocoPara && pagamento.trocoPara > total ? centavos(pagamento.trocoPara) : 0;
  const onde = pedido.totem ? 'no caixa' : entrega ? 'na entrega' : 'na retirada';
  const descricaoPagamento = textoBanco(`${NOME_DA_FORMA[pagamento.forma]} ${onde}${trocoPara ? ` (troco para ${brl(trocoPara)})` : ''}`, 60);

  // A API não tem campo de observação: o recado vai na referência da entrega, que a loja vê no pedido.
  const aviso = pedido.totem ? `TOTEM ${pedido.totem}: PAGAR NO CAIXA.` : entrega ? '' : 'RETIRADA NA LOJA.';
  const referencia = textoBanco(
    [aviso, entrega?.referencia ?? '', trocoPara ? `Troco para ${brl(trocoPara)}.` : '', pedido.observacoes ?? ''].filter(Boolean).join(' '),
    250,
  );
  const endereco = entrega
    ? {
        cep: digitos(entrega.cep).slice(0, 8),
        logradouro: textoBanco(entrega.rua, 200),
        numero: textoBanco(entrega.numero, 20),
        bairro: textoBanco(entrega.bairro, 100),
        cidade: textoBanco(entrega.cidade, 100),
        uf: textoBanco(entrega.estado, 2).toUpperCase(),
        complemento: textoBanco(entrega.complemento, 150),
      }
    : {
        cep: config.retirada!.cep,
        logradouro: textoBanco(config.retirada!.logradouro, 200),
        numero: textoBanco(config.retirada!.numero, 20),
        bairro: textoBanco(config.retirada!.bairro, 100),
        cidade: textoBanco(config.retirada!.cidade, 100),
        uf: config.retirada!.uf,
        complemento: '',
      };

  const email = textoBanco(pedido.cliente.email, 120);
  const documento = documentoValido(pedido.cliente.documento);
  return {
    codigoEcommerce: textoBanco(pedido.referenciaExterna, 100),
    ...(config.canal ? { canal: config.canal } : {}),
    transporteMetodo: entrega ? 'Delivery' : 'Retirada',
    pagamentoRealizado: false,
    valorTotal: total,
    valorFrete: frete,
    valorDesconto: desconto,
    cliente: {
      nome: textoBanco(pedido.cliente.nome, 100) || 'Cliente',
      telefone: digitos(pedido.cliente.telefone).slice(-13),
      ...(email ? { email } : {}),
      ...(documento ? { documento } : {}),
    },
    entrega: { ...endereco, referencia },
    itens: itens.map((i) => ({
      codigoMercadoria: i.codigo,
      descricao: i.nome,
      quantidade: i.quantidade,
      valorUnitario: i.preco,
      totalDesconto: i.desconto,
      totalProduto: i.bruto,
      totalLiquido: i.liquido,
    })),
    pagamentos: [
      {
        pagamentoRealizado: false,
        codigoCondicaoPagamento: config.condicoes[pagamento.forma],
        forma: FORMA_ERP[pagamento.forma],
        descricao: descricaoPagamento,
        valorTotal: total,
        quantidadeParcelas: 1,
      },
    ],
  };
}

/** Etapas do pedido na API (calculadas pelo ERP a partir da pré-venda, da venda e da entrega). */
const ETAPAS: Record<string, string> = {
  RECEBIDO: 'Recebido pela loja',
  EM_SEPARACAO: 'Em separação',
  FATURADO: 'Faturado',
  EM_ENTREGA: 'Saiu para entrega',
  ENTREGUE: 'Entregue',
  CANCELADO: 'Cancelado',
  DEVOLVIDO: 'Devolvido',
};
/** Depois da venda: pago na loja (o cliente paga ao receber ou no caixa). */
const VENDIDO = new Set(['FATURADO', 'EM_ENTREGA', 'ENTREGUE']);

/** Número da nota a partir da chave de acesso (44 dígitos: o nNF fica nas posições 26 a 34). */
export function numeroDaNota(chave: string): string {
  const d = digitos(chave);
  return d.length === 44 ? String(Number(d.slice(25, 34))) : '';
}

/** Pedido da API (consulta, cancelamento) no formato do contrato. Só RECEBIDO ainda pode ser cancelado pela API. */
export function situacaoDoPedido(r: Bruto): SituacaoPedido {
  const status = texto(r.status).toUpperCase();
  const descricao = ETAPAS[status] ?? (titulo(status) || 'Sem situação');
  const nota = r.notaFiscal && typeof r.notaFiscal === 'object' ? (r.notaFiscal as Bruto) : null;
  const situacao: SituacaoPedido = { status, descricao, cancelavel: status === 'RECEBIDO' };
  if (!VENDIDO.has(status)) return situacao;
  const chave = digitos(nota?.chave);
  const notaValida = !!chave && texto(nota?.status).toUpperCase() !== 'CANCELADA';
  const pago: DocumentoFiscal = { numero: notaValida ? numeroDaNota(chave) : '', ...(notaValida ? { chave } : {}) };
  const tipo = texto(nota?.modelo) === '55' ? 'NF-e' : 'NFC-e';
  return { ...situacao, descricao: pago.numero ? `${descricao} · ${tipo} nº ${pago.numero}` : descricao, pago };
}

/** O idExterno que criarPedido devolve: o código do pedido no ERP. */
export function lerIdExterno(idExterno: string): number {
  const codigo = String(idExterno ?? '').trim();
  if (!/^\d{1,10}$/.test(codigo)) throw new RecusadoPelaPlataforma('Pedido do ERP não reconhecido.');
  return Number(codigo);
}

/** Espera entre reenvios quando o ERP ainda está gravando outro pedido (PEDIDO_EM_PROCESSAMENTO). */
export const reenvio = { esperasMs: [1000, 3000] };
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

const pedidoSumiu = () => new RecusadoPelaPlataforma('O pedido não foi encontrado no ERP desta loja.');

// ── Conector ──────────────────────────────────────────────────────────────────────────────────────────────

const MENSAGEM_CHAVE =
  'A API da Automatiza recusou a chave. Confira a chave de integração (Cadastro › Parceiro e-Commerce, com o parceiro ATIVO) e se ela foi gerada na loja deste CNPJ: a chave vale só na loja onde foi gerada.';

function copia(ctx: CtxConector): CatalogoLocal {
  if (!ctx.catalogoLocal) throw new RecusadoPelaPlataforma('O catálogo sincronizado não está disponível agora.');
  return ctx.catalogoLocal;
}

function configObrigatoria(ctx: CtxConector): ConfigPedidoApi {
  const config = lerConfigPedidoApi(ctx.credenciais);
  if (typeof config === 'string') throw new RecusadoPelaPlataforma(config);
  return config;
}

const cnpjFormatado = (c: string): string => digitos(c).replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

export const conectorAutomatizaApi: Conector = {
  id: 'automatiza-api',
  nome: 'ERP Automatiza (API de e-commerce)',
  // Limite da API não publicado (ela responde 429): ritmo moderado.
  ritmo: { porSegundo: 5, rajada: 10 },
  timeoutMs: 30_000,
  // Cópia completa de hora em hora (só ela traz produto novo ou que voltou a ter estoque); saldos e preços a cada 5 min.
  sincronizacao: { minutos: 60 },
  atualizacao: { minutos: 5 },
  // A API não tem imagens: a farmácia publica as fotos num FTP, nomeadas pelo código de barras.
  fotosFtp: { minutos: 60 },
  // Farmácia: o pedido entra no ERP e o cliente paga ao receber, na retirada ou no caixa (totem).
  pagamentoNaEntrega: true,
  capacidades: {
    buscaTextual: true,
    categorias: true,
    variacoes: false,
    estoque: true,
    relacionados: false,
    cotarFrete: false,
    criarPedido: true,
    oauth: false,
    historicoCliente: false,
  },
  camposDeCredencial: [
    {
      chave: 'url_api',
      rotulo: 'Endereço da API',
      tipo: 'url',
      obrigatorio: true,
      ajuda: 'O endereço que a Automatiza informa na implantação, começando com https://, sem /api/v1 no fim.',
    },
    {
      chave: 'plataforma',
      rotulo: 'Produtos do catálogo',
      tipo: 'select',
      obrigatorio: false,
      opcoes: [
        { valor: 'Ecommerce', rotulo: 'Liberados para e-commerce (padrão)' },
        { valor: 'Delivery', rotulo: 'Liberados para delivery' },
        { valor: SEM_FILTRO, rotulo: 'Todos os produtos ativos' },
      ],
      ajuda: 'O pedido com produto não liberado para e-commerce no ERP é recusado.',
    },
    ...camposPedidoApi(),
    ...camposFtpFotos(),
  ],
  // Cada filial tem o seu CNPJ e a sua chave (a chave do ERP vale só na loja onde foi gerada): catálogo e pedidos por filial.
  camposDeUnidade: camposUnidadeApi(),

  // A chave vai para o endereço da API (campo url, conferido pela plataforma); a senha do FTP, para o FTP.
  destino: (c) => ({ ftp_senha: destinoFtp(c) }),

  validarUnidade(c) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test((c.api_key ?? '').trim())) {
      return 'A chave de integração é um código no formato 3f2b8c1e-9d4a-4e7b-a1c2-5d6e7f8a9b0c (copie do ERP, sem espaços).';
    }
    if (!cnpjValido(c.cnpj ?? '')) return 'Confira o CNPJ da filial: os dígitos não batem.';
    const pedido = lerConfigPedidoApi(c);
    return typeof pedido === 'string' ? pedido : null;
  },

  validarCredenciais(c) {
    const plataforma = (c.plataforma ?? '').trim();
    if (plataforma && plataforma !== SEM_FILTRO && !PLATAFORMAS.includes(plataforma)) return 'Escolha uma das opções de produtos do catálogo.';
    const pedido = lerConfigPedidoApi(c);
    if (typeof pedido === 'string') return pedido;
    const ftp = lerCredenciaisFtp(c);
    return typeof ftp === 'string' ? ftp : null;
  },

  async testarConexao(ctx) {
    try {
      await chamar(ctx, 'testar_conexao', '/products', { params: { PageSize: 1, PageIndex: 0 } });
    } catch (e) {
      if (e instanceof CredencialInvalida) return { ok: false, mensagem: MENSAGEM_CHAVE };
      throw e;
    }
    const loja = `Automatiza, CNPJ ${cnpjFormatado(ctx.credenciais.cnpj ?? '')}`;
    const { sincronizadoEm, total } = await copia(ctx).estado();
    if (!sincronizadoEm) return { ok: false, mensagem: `API conectada (${loja}), mas os produtos ainda não foram sincronizados. Clique em "Sincronizar agora".` };
    if (!total) return { ok: false, mensagem: `API conectada (${loja}), mas nenhum produto ativo, liberado, com estoque e preço foi encontrado.` };
    return { ok: true, nomeLoja: `${loja} (${total} ${total === 1 ? 'produto' : 'produtos'})` };
  },

  async lerCatalogoCompleto(ctx) {
    const plataforma = filtroPlataforma(ctx.credenciais);
    const brutos = await lerTodas(ctx, 'sincronizar_catalogo', '/products', {
      Situacoes: 'ATIVO',
      ControleEspecial: false,
      ...(plataforma ? { Plataformas: plataforma } : {}),
    });
    const produtos = brutos.map(produtoDaApi).filter((p): p is ProdutoSincronizado => !!p);
    const usadas = new Set(produtos.flatMap((p) => p.produto.categoriaIds));
    return { produtos, categorias: categoriasDaApi(brutos, usadas) };
  },

  // Só saldos e preços que mudaram: produto novo (ou que voltou a ter estoque) entra na próxima cópia completa.
  async lerAlteracoes(ctx, desde) {
    const params = { DataAlteracaoInicial: dataHoraLoja(desde) };
    const [saldosBrutos, precosBrutos] = [
      await lerTodas(ctx, 'saldos_alterados', '/products/stock', params),
      await lerTodas(ctx, 'precos_alterados', '/products/prices', params),
    ];
    const saldos = new Map<string, number>();
    const precos = new Map<string, PrecoProduto | null>();
    const eans = new Map<string, string>();
    for (const r of saldosBrutos) {
      const codigo = codigoDe(r);
      if (!codigo) continue;
      saldos.set(codigo, ativo(r) ? Math.max(0, Math.floor(numero(r.saldo))) : 0);
      if (eanDe(r)) eans.set(codigo, eanDe(r));
    }
    for (const r of precosBrutos) {
      const codigo = codigoDe(r);
      if (!codigo) continue;
      precos.set(codigo, ativo(r) ? precoDoRegistro(r) : null);
      if (eanDe(r)) eans.set(codigo, eanDe(r));
    }
    const codigos = [...new Set([...saldos.keys(), ...precos.keys()])];
    if (!codigos.length) return [];
    const local = copia(ctx);
    const daCopia = local.produtosComSku
      ? await local.produtosComSku(codigos)
      : (await Promise.all(codigos.map((c) => local.produto(c)))).filter((p): p is Produto => !!p);
    return aplicarAlteracoes(daCopia, saldos, precos, eans);
  },

  async criarPedido(ctx, pedido) {
    const corpo = corpoDoPedido(pedido, configObrigatoria(ctx));
    for (let tentativa = 0; ; tentativa++) {
      try {
        // Reenviar o mesmo codigoEcommerce e canal não duplica: o ERP devolve o pedido já gravado.
        const r = (await chamar(ctx, 'criar_pedido', '/orders', { metodo: 'POST', corpo })) as Bruto;
        const codigo = texto(r?.codigo);
        if (!/^\d+$/.test(codigo)) throw new RecusadoPelaPlataforma('O ERP não devolveu o número do pedido.');
        const criado: PedidoCriado = { idExterno: codigo, numero: codigo, status: 'RECEBIDO' };
        return criado;
      } catch (e) {
        const esperar = reenvio.esperasMs[tentativa];
        if (e instanceof RecusadoPelaPlataforma && e.codigos.includes('PEDIDO_EM_PROCESSAMENTO') && esperar !== undefined) {
          await dormir(esperar);
          continue;
        }
        throw e;
      }
    }
  },

  async situacaoPedido(ctx, idExterno) {
    const codigo = lerIdExterno(idExterno);
    try {
      return situacaoDoPedido((await chamar(ctx, 'situacao_pedido', `/orders/${codigo}`)) as Bruto);
    } catch (e) {
      if (e instanceof NaoEncontrado) throw pedidoSumiu();
      throw e;
    }
  },

  // Só antes da separação (RECEBIDO); cancelar de novo um pedido cancelado não dá erro.
  async cancelarPedido(ctx, idExterno) {
    const codigo = lerIdExterno(idExterno);
    try {
      return situacaoDoPedido((await chamar(ctx, 'cancelar_pedido', `/orders/${codigo}/cancel`, { metodo: 'POST' })) as Bruto);
    } catch (e) {
      if (e instanceof NaoEncontrado) throw pedidoSumiu();
      if (e instanceof RecusadoPelaPlataforma && e.codigos.includes('PEDIDO_EM_SEPARACAO')) {
        throw new RecusadoPelaPlataforma('A loja já começou a separar o pedido: o cancelamento precisa ser feito pela loja.');
      }
      throw e;
    }
  },

  listarCategorias: async (ctx) => copia(ctx).categorias(),
  listarProdutos: async (ctx, filtro) => copia(ctx).produtos(filtro),
  obterProduto: async (ctx, id) => copia(ctx).produto(id.trim()),
};
