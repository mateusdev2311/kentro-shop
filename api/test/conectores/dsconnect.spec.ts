import {
  baseDaApi,
  conectorDsConnect,
  dataHoraErp,
  idCategoria,
  ITENS_POR_PAGINA,
  listaDe,
  montarCatalogo,
  precoDoRegistro,
  totalDePaginas,
} from '../../src/conectores/dsconnect/dsconnect.conector';
import { CatalogoLocal, CtxConector, RequisicaoConector, RespostaConector } from '../../src/conectores/nucleo/conector';
import { CredencialInvalida, NaoEncontrado } from '../../src/conectores/nucleo/erros';
import { copiaEmMemoria } from './catalogo-memoria';

// Respostas sintéticas: o formato real do DS Connect precisa ser conferido com o openapi.json do Portal do Cliente.

const CREDENCIAIS = { url_api: 'https://dsconnect.teste/api/v1/', api_key: 'chave-certa', loja: '7', fotos: 'sim', historico: 'sim' };

const CADASTRO = [
  { codigo: 1001, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: { codigo: 1, descricao: 'PRETO' }, tamanho: 'P', marca: 'MARCA X', colecao: 'VERAO 27', classe: 'CAMISETAS', codigosBarras: ['7890000001001'], ativo: true },
  { codigo: 1002, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: { codigo: 1, descricao: 'PRETO' }, tamanho: 'M', classe: 'CAMISETAS', ativo: true },
  { codigo: 1003, referencia: 'CAM-01', descricao: 'CAMISETA BASICA', cor: { codigo: 2, descricao: 'BRANCO' }, tamanho: 'P', classe: 'CAMISETAS', ativo: true },
  { codigo: 2001, referencia: 'BOL-9', descricao: 'BOLSA COURO', classe: 'ACESSORIOS', ativo: true },
  { codigo: 3001, referencia: 'VEL-1', descricao: 'SEM SALDO', classe: 'CAMISETAS', ativo: true },
  { codigo: 4001, referencia: 'INA-1', descricao: 'INATIVO', classe: 'CAMISETAS', ativo: false },
  { codigo: 5001, referencia: 'SEMPRECO', descricao: 'SEM PRECO', classe: 'CAMISETAS', ativo: true },
];
const SALDOS = [
  { loja: 7, produto: 1001, saldo: 3 },
  { loja: 7, produto: 1002, saldo: 0 },
  { loja: 7, produto: 1003, saldo: 2 },
  { loja: 7, produto: 2001, saldo: 1 },
  { loja: 7, produto: 4001, saldo: 9 },
  { loja: 7, produto: 5001, saldo: 9 },
  { loja: 8, produto: 3001, saldo: 9 }, // outra loja
];
const PRECOS = [
  { produto: 1001, loja: 7, precoVenda: '79,90', precoPromocional: 59.9 },
  { produto: 1002, loja: 7, precoVenda: 79.9 },
  { produto: 1003, loja: 7, precoVenda: 89.9 },
  { produto: 2001, loja: 3, precoVenda: 300 }, // região: outra loja
  { produto: 2001, loja: 7, precoVenda: 250 },
  { produto: 4001, loja: 7, precoVenda: 10 },
];
const FOTOS = [
  { referencia: 'CAM-01', cor: 'PRETO', url: 'http://img.teste/cam-preto.jpg' },
  { referencia: 'BOL-9', url: 'https://img.teste/bolsa.jpg' },
  { referencia: 'BOL-9', foto: 'iVBORw0KGgo...' }, // base64: ignorada
];

interface Chamada {
  caminho: string;
  params: Record<string, string>;
  chave?: string;
}

function servidor(rotas: Record<string, (params: Record<string, string>) => unknown>, chamadas: Chamada[] = []) {
  return {
    chamadas,
    async requisitar(req: RequisicaoConector): Promise<RespostaConector> {
      const url = new URL(req.url);
      const params = Object.fromEntries(url.searchParams);
      chamadas.push({ caminho: url.pathname, params, chave: req.cabecalhos?.['X-Api-Key'] });
      if (req.cabecalhos?.['X-Api-Key'] !== 'chave-certa') throw new CredencialInvalida();
      const rota = Object.keys(rotas).find((r) => (r.endsWith('*') ? url.pathname.startsWith(r.slice(0, -1)) : url.pathname === r));
      if (!rota) throw new NaoEncontrado();
      return { status: 200, corpo: rotas[rota](params) };
    },
  };
}

/** Lista paginada no envelope { dados, totalPaginas } com a página pedida. */
const paginado = (todos: unknown[]) => (p: Record<string, string>) => {
  const por = Number(p.itensPorPagina);
  const pagina = Number(p.pagina);
  return { dados: todos.slice((pagina - 1) * por, pagina * por), totalPaginas: Math.max(1, Math.ceil(todos.length / por)) };
};

const ROTAS = {
  '/api/v2/saldos': paginado(SALDOS),
  '/api/v1/produtos/preco': paginado(PRECOS),
  '/api/v1/produtos': paginado(CADASTRO),
  '/api/v1/produtos/fotos/*': paginado(FOTOS),
  '/api/v1/lojas': () => [{ codigo: 7, nomeFantasia: 'LOJA CENTRO' }],
};

const ctx = (http: CtxConector['http'], catalogoLocal?: CatalogoLocal, credenciais = CREDENCIAIS): CtxConector => ({
  lojaId: 'ds',
  credenciais,
  http,
  salvarCredenciais: async () => undefined,
  catalogoLocal: catalogoLocal ?? copiaEmMemoria([], [], null),
});

describe('conector DS Connect (ERP Data System)', () => {
  it('envia a chave no X-Api-Key, tira o /api/v1 do endereço e lê só a loja configurada', async () => {
    const http = servidor(ROTAS);
    await conectorDsConnect.lerCatalogoCompleto!(ctx(http));
    expect(baseDaApi(CREDENCIAIS)).toBe('https://dsconnect.teste');
    expect(http.chamadas.every((c) => c.chave === 'chave-certa')).toBe(true);
    expect(http.chamadas.map((c) => c.caminho)).toEqual(['/api/v2/saldos', '/api/v1/produtos/preco', '/api/v1/produtos', '/api/v1/produtos/fotos/2000-01-01']);
    expect(http.chamadas[0].params).toMatchObject({ loja: '7', comEstoqueApenas: 'true', itensPorPagina: String(ITENS_POR_PAGINA), pagina: '1' });
    expect(http.chamadas[1].params).toMatchObject({ lojas: '7' });
  });

  it('agrupa as grades da referência em variações, com preço da loja, promoção e estoque', async () => {
    const { produtos, categorias } = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(ROTAS)));
    expect(produtos.map((p) => p.produto.id).sort()).toEqual(['ref-BOL-9', 'ref-CAM-01']);
    const camiseta = produtos.find((p) => p.produto.id === 'ref-CAM-01')!;
    expect(camiseta.produto).toMatchObject({
      sku: 'CAM-01',
      nome: 'CAMISETA BASICA',
      descricao: 'Marca: MARCA X\nColeção: VERAO 27',
      preco: 59.9,
      precoDe: 79.9,
      estoque: 5,
      disponivel: true,
      atributosVariacao: ['Cor', 'Tamanho'],
      imagens: ['https://img.teste/cam-preto.jpg'],
      categoriaIds: [idCategoria('CAMISETAS')],
    });
    // O M preto está sem saldo: fica de fora da cópia (entra quando o saldo voltar, pela atualização).
    expect(camiseta.produto.variacoes.map((v) => [v.sku, v.nome, v.estoque, v.preco, v.imagem])).toEqual([
      ['1003', 'BRANCO / P', 2, 89.9, undefined],
      ['1001', 'PRETO / P', 3, 59.9, 'https://img.teste/cam-preto.jpg'],
    ]);
    expect(camiseta.termos).toContain('7890000001001');
    expect(camiseta.codigoBarras).toBe('7890000001001');
    // Referência com um SKU sem grade: produto simples, com o preço da loja (não o da outra região).
    const bolsa = produtos.find((p) => p.produto.id === 'ref-BOL-9')!.produto;
    expect(bolsa).toMatchObject({ sku: '2001', preco: 250, estoque: 1, variacoes: [], imagens: ['https://img.teste/bolsa.jpg'] });
    expect(categorias).toEqual([
      { id: idCategoria('ACESSORIOS'), nome: 'Acessorios' },
      { id: idCategoria('CAMISETAS'), nome: 'Camisetas' },
    ]);
  });

  it('pagina pelas informações da resposta e, sem elas, para na página incompleta', async () => {
    const muitos = Array.from({ length: ITENS_POR_PAGINA + 3 }, (_, i) => ({ loja: 7, produto: 9000 + i, saldo: 1 }));
    const chamadas: Chamada[] = [];
    // Sem envelope (lista pura): a segunda página vem incompleta.
    const http = servidor({ ...ROTAS, '/api/v2/saldos': (p) => muitos.slice((Number(p.pagina) - 1) * ITENS_POR_PAGINA, Number(p.pagina) * ITENS_POR_PAGINA) }, chamadas);
    await conectorDsConnect.lerCatalogoCompleto!(ctx(http));
    expect(chamadas.filter((c) => c.caminho === '/api/v2/saldos').map((c) => c.params.pagina)).toEqual(['1', '2']);
    expect(totalDePaginas({ paginacao: { totalRegistros: 1001 } }, 500)).toBe(3);
    expect(totalDePaginas([], 500)).toBeNull();
    expect(listaDe({ data: { content: [{ a: 1 }] } })).toEqual([{ a: 1 }]);
  });

  it('sem saldo na loja não gasta tokens com o resto', async () => {
    const http = servidor({ ...ROTAS, '/api/v2/saldos': () => ({ dados: [] }) });
    expect(await conectorDsConnect.lerCatalogoCompleto!(ctx(http))).toEqual({ produtos: [], categorias: [] });
    expect(http.chamadas).toHaveLength(1);
  });

  it('depois da primeira cópia, lê só as fotos novas e mantém as que a cópia já tinha', async () => {
    const primeira = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(ROTAS)));
    const anterior = copiaEmMemoria(primeira.produtos, primeira.categorias, new Date('2026-12-01T12:00:00Z'));
    const http = servidor({ ...ROTAS, '/api/v1/produtos/fotos/*': () => ({ dados: [] }) });
    const segunda = await conectorDsConnect.lerCatalogoCompleto!(ctx(http, anterior));
    expect(http.chamadas.find((c) => c.caminho.startsWith('/api/v1/produtos/fotos/'))!.caminho).toBe('/api/v1/produtos/fotos/2026-11-30');
    const camiseta = segunda.produtos.find((p) => p.produto.id === 'ref-CAM-01')!.produto;
    expect(camiseta.imagens).toEqual(['https://img.teste/cam-preto.jpg']);
    expect(camiseta.variacoes.find((v) => v.sku === '1001')!.imagem).toBe('https://img.teste/cam-preto.jpg');
  });

  it('fotos desligadas ou rota de fotos não liberada: segue sem fotos', async () => {
    const semFotos = servidor(ROTAS);
    await conectorDsConnect.lerCatalogoCompleto!(ctx(semFotos, undefined, { ...CREDENCIAIS, fotos: 'nao' }));
    expect(semFotos.chamadas.some((c) => c.caminho.includes('/fotos/'))).toBe(false);
    const { '/api/v1/produtos/fotos/*': _, ...semRota } = ROTAS;
    const { produtos } = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(semRota)));
    expect(produtos.every((p) => !p.produto.imagens.length)).toBe(true);
  });

  it('atualização: só os saldos que movimentaram (1 chamada) e o SKU novo com estoque pelo código', async () => {
    const { produtos, categorias } = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(ROTAS)));
    const local = copiaEmMemoria(produtos, categorias, new Date('2026-12-01T12:00:00Z'));
    const http = servidor({
      ...ROTAS,
      '/api/v1/saldos/movimentados': () => ({
        dados: [
          { loja: 7, produto: 1001, saldo: 0 }, // vendeu tudo
          { loja: 7, produto: 1003, saldo: 2 }, // movimentou sem mudar
          { loja: 7, produto: 1002, saldo: 4 }, // voltou a ter estoque (não está na cópia)
        ],
      }),
      '/api/v1/produtos/7/1002': () => CADASTRO[1],
      '/api/v1/produtos/preco': (p) => ({ dados: PRECOS.filter((r) => !p.produto || String(r.produto) === p.produto) }),
    });
    const alterados = await conectorDsConnect.lerAlteracoes!(ctx(http, local), new Date('2026-12-01T12:00:00Z'));
    expect(http.chamadas.map((c) => c.caminho)).toEqual(['/api/v1/saldos/movimentados', '/api/v1/produtos/7/1002', '/api/v1/produtos/preco']);
    expect(http.chamadas[0].params).toMatchObject({ loja: '7', dataHora: '2026-12-01T09:00:00' });
    expect(alterados).toHaveLength(1);
    const camiseta = alterados[0].produto;
    expect(camiseta.variacoes.map((v) => [v.sku, v.estoque, v.disponivel])).toEqual([
      ['1003', 2, true],
      ['1002', 4, true],
      ['1001', 0, false],
    ]);
    // O preço do produto passa a ser o da variação mais barata disponível (o P preto em promoção esgotou).
    expect(camiseta).toMatchObject({ preco: 79.9, estoque: 6, disponivel: true });
    expect(camiseta.precoDe).toBeUndefined();
  });

  it('atualização sem movimento não muda nada', async () => {
    const http = servidor({ ...ROTAS, '/api/v1/saldos/movimentados': () => ({ dados: [] }) });
    expect(await conectorDsConnect.lerAlteracoes!(ctx(http), new Date())).toEqual([]);
    expect(http.chamadas).toHaveLength(1);
  });

  it('promoção vencida não vale; preço em texto com vírgula é lido', () => {
    const agora = new Date('2026-12-01T12:00:00Z');
    expect(precoDoRegistro({ precoVenda: '1.234,50' }, agora)).toEqual({ preco: 1234.5 });
    expect(precoDoRegistro({ precoVenda: 100, precoPromocional: 80, dataFimPromocao: '2026-11-01' }, agora)).toEqual({ preco: 100 });
    expect(precoDoRegistro({ precoVenda: 100, precoPromocional: 80, dataFimPromocao: '2026-12-31' }, agora)).toEqual({ preco: 80, precoDe: 100 });
    expect(precoDoRegistro({ precoVenda: 0 }, agora)).toBeNull();
    expect(dataHoraErp(new Date('2026-12-01T03:15:00Z'))).toBe('2026-12-01T00:15:00');
  });

  it('testa a conexão pela loja da chave e explica a recusa (inclusive o bloqueio fora do Brasil)', async () => {
    const vazia = await conectorDsConnect.testarConexao(ctx(servidor(ROTAS)));
    expect(vazia).toEqual({ ok: false, mensagem: expect.stringContaining('LOJA CENTRO') });
    const { produtos, categorias } = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(ROTAS)));
    const local = copiaEmMemoria(produtos, categorias, new Date());
    expect(await conectorDsConnect.testarConexao(ctx(servidor(ROTAS), local))).toEqual({ ok: true, nomeLoja: 'LOJA CENTRO (2 produtos)' });
    const recusada = await conectorDsConnect.testarConexao(ctx(servidor(ROTAS), local, { ...CREDENCIAIS, api_key: 'errada' }));
    expect(recusada).toEqual({ ok: false, mensagem: expect.stringContaining('Brasil') });
    const semLoja = await conectorDsConnect.testarConexao(ctx(servidor({ ...ROTAS, '/api/v1/lojas': () => [] }), local));
    expect(semLoja).toEqual({ ok: false, mensagem: expect.stringContaining('loja 7 não está liberada') });
  });

  it('confere o código da loja e a chave ao salvar', () => {
    expect(conectorDsConnect.validarCredenciais!(CREDENCIAIS)).toBeNull();
    expect(conectorDsConnect.validarCredenciais!({ ...CREDENCIAIS, loja: '7; DROP' })).toMatch(/código da loja/);
    expect(conectorDsConnect.validarCredenciais!({ ...CREDENCIAIS, api_key: 'a b' })).toMatch(/espaços/);
  });

  it('histórico pelo CPF: endereço do cadastro e compras ligadas aos produtos da cópia', async () => {
    const { produtos, categorias } = await conectorDsConnect.lerCatalogoCompleto!(ctx(servidor(ROTAS)));
    const local = copiaEmMemoria(produtos, categorias, new Date());
    const http = servidor({
      '/api/v1/clientes/cpfCnpj/12345678901': () => ({ dados: [{ nome: 'MARIA', email: 'maria@teste.br', cep: '01001-000', uf: 'sp', cidade: 'São Paulo', bairro: 'Sé', logradouro: 'Praça da Sé', numero: '1' }] }),
      '/api/v1/vendas-exceto-crediario/cpf/12345678901': () => [
        { codigo: 55, dataVenda: '2026-10-01', valorTotal: 149.8, itens: [{ produto: 1001, quantidade: 2, descricao: 'CAMISETA BASICA' }] },
      ],
    });
    const h = await conectorDsConnect.historicoDoCliente!(ctx(http, local), { telefone: '5511999999999', documento: '123.456.789-01' });
    expect(h).toEqual({
      nome: 'MARIA',
      email: 'maria@teste.br',
      enderecos: [{ cep: '01001000', estado: 'SP', cidade: 'São Paulo', bairro: 'Sé', rua: 'Praça da Sé', numero: '1', complemento: undefined }],
      pedidos: [{ numero: '55', data: '2026-10-01', total: 149.8, itens: [{ sku: '1001', nome: 'CAMISETA BASICA', quantidade: 2, produtoId: 'ref-CAM-01', variacaoId: '1001' }] }],
    });
    // Sem CPF não chama a API (não gasta tokens).
    const semCpf = servidor({});
    expect(await conectorDsConnect.historicoDoCliente!(ctx(semCpf, local), { telefone: '5511999999999' })).toBeNull();
    expect(semCpf.chamadas).toHaveLength(0);
  });

  it('monta o catálogo ignorando SKU inativo, sem preço ou sem saldo', () => {
    const { produtos } = montarCatalogo({
      cadastro: CADASTRO,
      saldos: new Map([['4001', 5], ['5001', 5], ['3001', 0]]),
      precos: new Map([['4001', { preco: 10 }], ['3001', { preco: 10 }]]),
      fotos: new Map(),
    });
    expect(produtos).toEqual([]);
  });
});
