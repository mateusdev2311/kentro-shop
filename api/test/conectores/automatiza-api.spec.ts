import {
  aplicarAlteracoes,
  cnpjValido,
  conectorAutomatizaApi,
  corpoDoPedido,
  dataHoraLoja,
  lerConfigPedidoApi,
  numeroDaNota,
  POR_PAGINA,
  precoDoRegistro,
  produtoDaApi,
  reenvio,
  situacaoDoPedido,
} from '../../src/conectores/automatiza/automatiza-api.conector';
import { idCategoria } from '../../src/conectores/automatiza/automatiza.conector';
import { CatalogoLocal, CtxConector, RequisicaoConector, RespostaConector } from '../../src/conectores/nucleo/conector';
import { CredencialInvalida, NaoEncontrado, RecusadoPelaPlataforma } from '../../src/conectores/nucleo/erros';
import { PedidoParaCriar } from '../../src/contratos/modelo';
import { copiaEmMemoria } from './catalogo-memoria';

// Respostas sintéticas no formato do contrato OpenAPI da API de e-commerce da Automatiza (v1, dezembro de 2026).

const CHAVE = '3f2b8c1e-9d4a-4e7b-a1c2-5d6e7f8a9b0c';
const CREDENCIAIS: Record<string, string> = {
  url_api: 'https://erp.teste/api/v1/',
  api_key: CHAVE,
  cnpj: '11.222.333/0001-81',
  condicao_dinheiro: '1',
  condicao_cartao: '2',
  condicao_pix: '245',
};

const produto = (codigo: number, extra: Record<string, unknown> = {}) => ({
  codigo,
  cnpj: '11222333000181',
  ean: `789000000${codigo}`,
  descricao: `PRODUTO ${codigo}`,
  codigoLaboratorio: 12,
  descricaoLaboratorio: 'LABORATORIO TESTE',
  codigoMarca: 3,
  descricaoMarca: 'MARCA TESTE',
  codigoGrupoPrincipal: 1,
  descricaoGrupoPrincipal: 'MEDICAMENTOS',
  codigoSubgrupo: 4,
  descricaoSubgrupo: 'ANALGESICOS',
  codigoCategoria: 9,
  descricaoCategoria: 'GENERICOS',
  precoVenda: 12.9,
  precoVendaPromocao: 0,
  descontoMonetario: 0,
  estoque: 10,
  controleEspecial: false,
  situacao: 'ATIVO',
  dataAlteracao: '2026-12-05T14:32:10',
  ...extra,
});

interface Chamada {
  metodo: string;
  caminho: string;
  params: URLSearchParams;
  cabecalhos: Record<string, string>;
  corpo?: unknown;
}

type Rota = (c: Chamada) => unknown;

function servidor(rotas: Record<string, Rota>) {
  const chamadas: Chamada[] = [];
  return {
    chamadas,
    async requisitar(req: RequisicaoConector): Promise<RespostaConector> {
      const url = new URL(req.url);
      const chamada = { metodo: req.metodo, caminho: url.pathname, params: url.searchParams, cabecalhos: req.cabecalhos ?? {}, corpo: req.corpo };
      chamadas.push(chamada);
      if (req.cabecalhos?.['X-Api-Key'] !== CHAVE) throw new CredencialInvalida();
      const rota = rotas[`${req.metodo} ${url.pathname}`];
      if (!rota) throw new NaoEncontrado();
      return { status: 200, corpo: rota(chamada) };
    },
  };
}

/** Lista paginada no envelope da API ({ pageIndex, pageSize, count, data }). */
const paginado = (todos: unknown[]) => (c: Chamada) => {
  const tamanho = Number(c.params.get('PageSize'));
  const pagina = Number(c.params.get('PageIndex'));
  return { pageIndex: pagina, pageSize: tamanho, count: todos.length, data: todos.slice(pagina * tamanho, (pagina + 1) * tamanho) };
};

const ctx = (http: CtxConector['http'], extra: Partial<CtxConector> = {}, credenciais = CREDENCIAIS): CtxConector => ({
  lojaId: 'biomax',
  credenciais,
  http,
  salvarCredenciais: async () => undefined,
  ...extra,
});

describe('conector ERP Automatiza (API de e-commerce)', () => {
  it('normaliza o produto: promoção vira "de", EAN na busca, laboratório e marca na descrição, categoria do subgrupo', () => {
    expect(produtoDaApi(produto(1520, { precoVendaPromocao: 9.9, descontoMonetario: 3 }))).toEqual({
      produto: {
        id: '1520',
        sku: '1520',
        nome: 'PRODUTO 1520',
        descricao: 'Laboratório: LABORATORIO TESTE\nMarca: MARCA TESTE',
        imagens: [],
        preco: 9.9,
        precoDe: 12.9,
        unidade: 'UN',
        estoque: 10,
        disponivel: true,
        // O mesmo id do conector de banco: trocar de conector não muda as categorias.
        categoriaIds: [idCategoria('ANALGESICOS')],
        variacoes: [],
      },
      termos: '7890000001520',
      codigoBarras: '7890000001520',
    });
  });

  it('deixa de fora inativo, controlado, sem estoque, sem preço e grupo de uso interno', () => {
    expect(produtoDaApi(produto(1, { situacao: 'INATIVO' }))).toBeNull();
    expect(produtoDaApi(produto(2, { controleEspecial: true }))).toBeNull();
    expect(produtoDaApi(produto(3, { estoque: 0 }))).toBeNull();
    expect(produtoDaApi(produto(4, { precoVenda: 0 }))).toBeNull();
    expect(produtoDaApi(produto(5, { descricaoGrupoPrincipal: 'USO E CONSUMO' }))).toBeNull();
    expect(produtoDaApi(produto(6, { descricao: '  ' }))).toBeNull();
  });

  it('preço: promoção vale; sem preço promocional, vale o desconto em reais', () => {
    expect(precoDoRegistro({ precoVenda: 20, precoVendaPromocao: 15 })).toEqual({ preco: 15, precoDe: 20 });
    expect(precoDoRegistro({ precoVenda: 20, descontoMonetario: 2.5 })).toEqual({ preco: 17.5, precoDe: 20 });
    expect(precoDoRegistro({ precoVenda: 20, precoVendaPromocao: 25 })).toEqual({ preco: 20 });
    expect(precoDoRegistro({ precoVenda: 0 })).toBeNull();
  });

  it('copia o catálogo página a página, com a chave e o CNPJ (só dígitos) em toda chamada', async () => {
    const todos = Array.from({ length: POR_PAGINA + 5 }, (_, i) => produto(1000 + i));
    todos.push(produto(5000, { controleEspecial: true }));
    const http = servidor({ 'GET /api/v1/products': paginado(todos) });
    const { produtos, categorias } = await conectorAutomatizaApi.lerCatalogoCompleto!(ctx(http));

    expect(produtos).toHaveLength(POR_PAGINA + 5);
    expect(categorias).toEqual([{ id: idCategoria('ANALGESICOS'), nome: 'Analgesicos' }]);
    expect(http.chamadas.map((c) => c.params.get('PageIndex'))).toEqual(['0', '1']);
    for (const c of http.chamadas) {
      expect(c.caminho).toBe('/api/v1/products');
      expect(c.cabecalhos).toEqual({ 'X-Api-Key': CHAVE, 'X-CNPJ': '11222333000181' });
      expect(c.params.get('Situacoes')).toBe('ATIVO');
      expect(c.params.get('ControleEspecial')).toBe('false');
      expect(c.params.get('Plataformas')).toBe('Ecommerce');
    }
  });

  it('com "todos os produtos ativos", não filtra por plataforma', async () => {
    const http = servidor({ 'GET /api/v1/products': paginado([produto(1)]) });
    await conectorAutomatizaApi.lerCatalogoCompleto!(ctx(http, {}, { ...CREDENCIAIS, plataforma: 'todas' }));
    expect(http.chamadas[0].params.has('Plataformas')).toBe(false);
  });

  it('atualização parcial: aplica saldos e preços alterados na cópia, desde a hora da loja', async () => {
    const copia: CatalogoLocal = copiaEmMemoria([produtoDaApi(produto(1))!, produtoDaApi(produto(2))!, produtoDaApi(produto(3))!], []);
    const http = servidor({
      'GET /api/v1/products/stock': paginado([
        { codigo: 1, ean: '7890000001', saldo: 0, situacao: 'ATIVO' },
        { codigo: 2, ean: '7890000002', saldo: 10, situacao: 'ATIVO' }, // sem mudança
        { codigo: 99, ean: '7890000099', saldo: 5, situacao: 'ATIVO' }, // fora da cópia: fica para a cópia completa
      ]),
      'GET /api/v1/products/prices': paginado([{ codigo: 3, ean: '7890000003', precoVenda: 15, precoVendaPromocao: 11, situacao: 'ATIVO' }]),
    });
    const alterados = await conectorAutomatizaApi.lerAlteracoes!(ctx(http, { catalogoLocal: copia }), new Date('2026-12-09T15:00:00Z'));

    expect(http.chamadas.map((c) => c.params.get('DataAlteracaoInicial'))).toEqual(['2026-12-09T12:00:00', '2026-12-09T12:00:00']);
    expect(alterados.map(({ produto: p, termos }) => ({ id: p.id, estoque: p.estoque, disponivel: p.disponivel, preco: p.preco, precoDe: p.precoDe, termos }))).toEqual([
      { id: '1', estoque: 0, disponivel: false, preco: 12.9, precoDe: undefined, termos: '7890000001' },
      { id: '3', estoque: 10, disponivel: true, preco: 11, precoDe: 15, termos: '7890000003' },
    ]);
  });

  it('atualização parcial: produto que saiu da tabela de preços sai da venda', () => {
    const [p] = [produtoDaApi(produto(1))!.produto];
    const [alterado] = aplicarAlteracoes([p], new Map(), new Map([['1', null]]), new Map());
    expect(alterado.produto.disponivel).toBe(false);
  });

  it('data da loja: horário de Brasília, sem fuso', () => {
    expect(dataHoraLoja(new Date('2026-12-01T11:30:00Z'))).toBe('2026-12-01T08:30:00');
  });

  describe('pedido', () => {
    const PEDIDO: PedidoParaCriar = {
      cliente: { nome: 'Ana Souza 😀', telefone: '5538988887777', documento: '123.456.789-09', email: 'ana@teste.com' },
      entrega: {
        tipo: 'entrega',
        endereco: { cep: '39400-000', estado: 'mg', cidade: 'Curvelo', bairro: 'Centro', rua: 'Rua A', numero: '10', complemento: 'Apto 2', referencia: 'Perto da praça' },
      },
      itens: [
        { produtoId: '101', sku: '101', nome: 'SABONETE NEUTRO 90G', quantidade: 2, precoUnitario: 3.99 },
        { produtoId: '103', sku: '103', nome: 'DIPIRONA 500MG', quantidade: 1, precoUnitario: 6.9 },
      ],
      frete: { titulo: 'Frete', valor: 5 },
      desconto: { valor: 1, motivo: 'Cupom' },
      pagamento: { forma: 'dinheiro', trocoPara: 50 },
      observacoes: 'Interfone quebrado',
      referenciaExterna: 'sessao-0001',
    };
    const config = () => lerConfigPedidoApi(CREDENCIAIS) as Exclude<ReturnType<typeof lerConfigPedidoApi>, string>;

    it('monta o corpo do envio: totais conferidos, desconto por item, condição da forma, troco e recado na referência', () => {
      expect(corpoDoPedido(PEDIDO, config())).toEqual({
        codigoEcommerce: 'sessao-0001',
        transporteMetodo: 'Delivery',
        pagamentoRealizado: false,
        valorTotal: 18.88,
        valorFrete: 5,
        valorDesconto: 1,
        cliente: { nome: 'Ana Souza', telefone: '5538988887777', email: 'ana@teste.com', documento: '12345678909' },
        entrega: {
          cep: '39400000',
          logradouro: 'Rua A',
          numero: '10',
          bairro: 'Centro',
          cidade: 'Curvelo',
          uf: 'MG',
          complemento: 'Apto 2',
          referencia: 'Perto da praça Troco para R$ 50,00. Interfone quebrado',
        },
        itens: [
          { codigoMercadoria: 101, descricao: 'SABONETE NEUTRO 90G', quantidade: 2, valorUnitario: 3.99, totalDesconto: 0.54, totalProduto: 7.98, totalLiquido: 7.44 },
          { codigoMercadoria: 103, descricao: 'DIPIRONA 500MG', quantidade: 1, valorUnitario: 6.9, totalDesconto: 0.46, totalProduto: 6.9, totalLiquido: 6.44 },
        ],
        pagamentos: [
          { pagamentoRealizado: false, codigoCondicaoPagamento: '1', forma: 'DINHEIRO', descricao: 'Dinheiro na entrega (troco para R$ 50,00)', valorTotal: 18.88, quantidadeParcelas: 1 },
        ],
      });
    });

    it('com o serviço de entrega configurado, a taxa vai como item e o frete fica 0', () => {
      const corpo = corpoDoPedido(PEDIDO, { ...config(), itemEntrega: 69379, canal: 'SITE' });
      expect(corpo).toMatchObject({ canal: 'SITE', valorFrete: 0, valorTotal: 18.88 });
      expect((corpo.itens as unknown[]).at(-1)).toEqual({
        codigoMercadoria: 69379,
        descricao: 'SERVICO DE ENTREGA',
        quantidade: 1,
        valorUnitario: 5,
        totalDesconto: 0,
        totalProduto: 5,
        totalLiquido: 5,
      });
    });

    it('retirada e totem usam o endereço da loja; CPF com dígito errado não vai (o ERP recusaria o pedido)', () => {
      const comLoja = lerConfigPedidoApi({
        ...CREDENCIAIS,
        retirada_cep: '39400-001',
        retirada_logradouro: 'Av. Principal',
        retirada_numero: '500',
        retirada_bairro: 'Centro',
        retirada_cidade: 'Curvelo',
        retirada_uf: 'mg',
      }) as ReturnType<typeof config>;
      const totem: PedidoParaCriar = {
        ...PEDIDO,
        cliente: { nome: 'Cliente', telefone: '', documento: '111.111.111-12' },
        entrega: { tipo: 'retirada', lojaRetiradaId: 'l1' },
        frete: undefined,
        pagamento: { forma: 'pix' },
        observacoes: undefined,
        totem: 'Entrada',
      };
      const corpo = corpoDoPedido(totem, comLoja);
      expect(corpo).toMatchObject({
        transporteMetodo: 'Retirada',
        valorFrete: 0,
        cliente: { nome: 'Cliente', telefone: '' },
        entrega: { cep: '39400001', logradouro: 'Av. Principal', numero: '500', bairro: 'Centro', cidade: 'Curvelo', uf: 'MG', referencia: 'TOTEM Entrada: PAGAR NO CAIXA.' },
        pagamentos: [{ codigoCondicaoPagamento: '245', forma: 'PIX', descricao: 'PIX no caixa' }],
      });
      expect(corpo.cliente).not.toHaveProperty('documento');
      // Sem o endereço da loja, a retirada não vai (o pedido segue para o atendente).
      expect(() => corpoDoPedido(totem, config())).toThrow(/endereço da filial/);
    });

    it('envia o pedido e devolve o código do ERP; reenvio (200) devolve o mesmo código', async () => {
      const http = servidor({ 'POST /api/v1/orders': () => ({ codigo: 4821, codigoEcommerce: 'sessao-0001', reenvio: false }) });
      expect(await conectorAutomatizaApi.criarPedido!(ctx(http), PEDIDO)).toEqual({ idExterno: '4821', numero: '4821', status: 'RECEBIDO' });
      expect(http.chamadas[0]).toMatchObject({ metodo: 'POST', caminho: '/api/v1/orders' });
      expect(http.chamadas[0].corpo).toEqual(corpoDoPedido(PEDIDO, config()));
    });

    it('ERP ocupado com outro pedido (PEDIDO_EM_PROCESSAMENTO): reenvia o mesmo pedido', async () => {
      const antes = reenvio.esperasMs;
      reenvio.esperasMs = [0, 0];
      let vezes = 0;
      const http = servidor({
        'POST /api/v1/orders': () => {
          vezes += 1;
          if (vezes < 3) throw new RecusadoPelaPlataforma('Outro pedido está sendo gravado.', ['PEDIDO_EM_PROCESSAMENTO']);
          return { codigo: 7, codigoEcommerce: 'sessao-0001', reenvio: true };
        },
      });
      try {
        expect((await conectorAutomatizaApi.criarPedido!(ctx(http), PEDIDO)).idExterno).toBe('7');
        expect(vezes).toBe(3);
      } finally {
        reenvio.esperasMs = antes;
      }
    });

    it('recusa do ERP (ex.: produto não liberado) volta com a mensagem da API, sem reenviar', async () => {
      const recusa = new RecusadoPelaPlataforma('A mercadoria 103 não está habilitada para e-commerce.', ['PEDIDO_MERCADORIA_NAO_HABILITADA']);
      const http = servidor({
        'POST /api/v1/orders': () => {
          throw recusa;
        },
      });
      await expect(conectorAutomatizaApi.criarPedido!(ctx(http), PEDIDO)).rejects.toBe(recusa);
      expect(http.chamadas).toHaveLength(1);
    });
  });

  describe('situação e cancelamento', () => {
    const CHAVE_NFCE = '31261211222333000181650010000123451000012345';

    it('número da nota sai da chave de acesso', () => {
      expect(numeroDaNota(CHAVE_NFCE)).toBe('12345');
      expect(numeroDaNota('')).toBe('');
    });

    it('etapas: só RECEBIDO pode ser cancelado; depois da venda, o pedido está pago com a nota', () => {
      expect(situacaoDoPedido({ status: 'RECEBIDO', notaFiscal: null })).toEqual({ status: 'RECEBIDO', descricao: 'Recebido pela loja', cancelavel: true });
      expect(situacaoDoPedido({ status: 'EM_SEPARACAO' })).toEqual({ status: 'EM_SEPARACAO', descricao: 'Em separação', cancelavel: false });
      expect(situacaoDoPedido({ status: 'FATURADO', notaFiscal: { chave: CHAVE_NFCE, status: 'AUTORIZADA', modelo: '65' } })).toEqual({
        status: 'FATURADO',
        descricao: 'Faturado · NFC-e nº 12345',
        cancelavel: false,
        pago: { numero: '12345', chave: CHAVE_NFCE },
      });
      expect(situacaoDoPedido({ status: 'ENTREGUE', notaFiscal: null })).toEqual({ status: 'ENTREGUE', descricao: 'Entregue', cancelavel: false, pago: { numero: '' } });
    });

    it('consulta a situação pelo código do ERP', async () => {
      const http = servidor({ 'GET /api/v1/orders/4821': () => ({ codigo: 4821, status: 'EM_ENTREGA', notaFiscal: null }) });
      expect(await conectorAutomatizaApi.situacaoPedido!(ctx(http), '4821')).toMatchObject({ status: 'EM_ENTREGA', descricao: 'Saiu para entrega' });
      await expect(conectorAutomatizaApi.situacaoPedido!(ctx(http), '9999')).rejects.toThrow('O pedido não foi encontrado no ERP desta loja.');
      await expect(conectorAutomatizaApi.situacaoPedido!(ctx(http), '7-4821')).rejects.toThrow('Pedido do ERP não reconhecido.');
    });

    it('cancela antes da separação; depois, explica que é com a loja', async () => {
      const http = servidor({
        'POST /api/v1/orders/4821/cancel': () => ({ codigo: 4821, status: 'CANCELADO' }),
        'POST /api/v1/orders/4822/cancel': () => {
          throw new RecusadoPelaPlataforma('O pedido já está em separação.', ['PEDIDO_EM_SEPARACAO']);
        },
      });
      expect(await conectorAutomatizaApi.cancelarPedido!(ctx(http), '4821')).toEqual({ status: 'CANCELADO', descricao: 'Cancelado', cancelavel: false });
      await expect(conectorAutomatizaApi.cancelarPedido!(ctx(http), '4822')).rejects.toThrow('A loja já começou a separar o pedido: o cancelamento precisa ser feito pela loja.');
    });
  });

  describe('credenciais e conexão', () => {
    it('integração: confere a configuração da rede (pedido e catálogo); a unidade: a chave (GUID), o CNPJ e o endereço da filial', () => {
      const validar = (c: Record<string, string>) => conectorAutomatizaApi.validarCredenciais!({ ...CREDENCIAIS, ...c });
      const unidade = (c: Record<string, string>) => conectorAutomatizaApi.validarUnidade!({ ...CREDENCIAIS, ...c });
      expect(validar({})).toBeNull();
      expect(validar({ condicao_pix: 'PIX' })).toMatch(/código numérico/);
      expect(validar({ plataforma: 'Marketplace' })).toMatch(/opções/);
      expect(unidade({})).toBeNull();
      expect(unidade({ api_key: 'chave errada' })).toMatch(/formato/);
      expect(unidade({ cnpj: '11.222.333/0001-82' })).toMatch(/CNPJ/);
      expect(unidade({ retirada_cep: '39400-001' })).toMatch(/rua, bairro e cidade/);
    });

    it('CNPJ e chave são da unidade (filial); a integração tem o endereço e o que vale para a rede toda', () => {
      const daIntegracao = conectorAutomatizaApi.camposDeCredencial.map((c) => c.chave);
      const daUnidade = conectorAutomatizaApi.camposDeUnidade!.map((c) => c.chave);
      expect(daIntegracao).toEqual(expect.arrayContaining(['url_api', 'plataforma', 'condicao_dinheiro', 'ftp_host']));
      expect(daIntegracao).not.toEqual(expect.arrayContaining(['cnpj']));
      expect(daUnidade).toEqual(['cnpj', 'api_key', 'retirada_cep', 'retirada_logradouro', 'retirada_numero', 'retirada_bairro', 'retirada_cidade', 'retirada_uf']);
      // Nenhum exemplo de cliente real nas ajudas.
      const ajudas = [...conectorAutomatizaApi.camposDeCredencial, ...conectorAutomatizaApi.camposDeUnidade!].map((c) => c.ajuda ?? '').join(' ');
      expect(ajudas).not.toMatch(/biomax|245/i);
    });

    it('CNPJ: dígitos verificadores', () => {
      expect(cnpjValido('11.222.333/0001-81')).toBe(true);
      expect(cnpjValido('11222333000182')).toBe(false);
      expect(cnpjValido('00000000000000')).toBe(false);
    });

    it('chave recusada: explica onde gerar e que ela vale só na loja do CNPJ', async () => {
      const http = servidor({});
      const r = await conectorAutomatizaApi.testarConexao(ctx(http, {}, { ...CREDENCIAIS, api_key: '00000000-0000-0000-0000-000000000000' }));
      expect(r).toEqual({ ok: false, mensagem: expect.stringContaining('Parceiro e-Commerce') });
    });

    it('conectado e sincronizado: mostra o CNPJ e o total da cópia', async () => {
      const http = servidor({ 'GET /api/v1/products': paginado([produto(1)]) });
      const copia = copiaEmMemoria([produtoDaApi(produto(1))!], []);
      expect(await conectorAutomatizaApi.testarConexao(ctx(http, { catalogoLocal: copia }))).toEqual({
        ok: true,
        nomeLoja: 'Automatiza, CNPJ 11.222.333/0001-81 (1 produto)',
      });
    });
  });
});
